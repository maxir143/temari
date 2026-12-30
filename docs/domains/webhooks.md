# Webhooks

Terms are defined in [glossary](../glossary.md). The delivery contract for consumers, with every event field, is in [apps/worker/src/WEBHOOKS.md](../../apps/worker/src/WEBHOOKS.md). Event field lists live only there.

## Rules

- **A subscription belongs to one account and names an HTTPS URL plus public event types** — an account must not be able to listen to another account's events.
- **The secret is returned once and stored encrypted** — a stored plaintext secret turns a database read into a delivery forgery key.
- **The body is the original event envelope and `webhook-id` is its `id`** — a consumer must be able to correlate a delivery with the event that caused it, not with an internal delivery job.
- **Appointment events may have no lead: busy time carries `lead_id` null** — hosts distinguish a lead visit from busy time, know which property a visit is for and whether its time moved. Fields: [WEBHOOKS.md](../../apps/worker/src/WEBHOOKS.md#delivery-behavior).
- **An assistant handoff of a lead already in handoff with a note, including a listening alert, emits one `temari.lead.handed_off.v1` with `repeat: true`; it changes no state and sends no handoff text; any other repeat emits nothing** — hosts handle one event per alert instead of a duplicate handoff. Fields: [WEBHOOKS.md](../../apps/worker/src/WEBHOOKS.md#other-event-fields).
- **A host delivers replies from `temari.message.delivery_requested.v1`** — the host picks its template from the event's `category`, sends, and reports with `message.delivery` keyed by the Temari `message_id`. A reply that a closed reply window holds back arrives as `temari.message.withheld.v1`, which carries the same `body`, `attachments` (empty when none), `channel`, `service`, `category` and `activity_id` it would have delivered, with `ref_source` and `ref_id` always null, since no message was stored ([send.ts](../../packages/core/src/conversations/send.ts)). Fields: [WEBHOOKS.md](../../apps/worker/src/WEBHOOKS.md#delivery-behavior).
- **Signing follows Standard Webhooks: `v1,<base64 HMAC-SHA256>` over `id.timestamp.rawBody`** — a portable scheme lets consumers verify with a standard library and keeps replay within a timestamp tolerance.
- **A request for a lead's file is signed with the account's active subscription secrets, one `v1` signature per secret, over `id.timestamp.url`, and only on its first hop** — a host serving a private file can prove the request came from Temari without a second credential.
- **Fan-out runs in a separate worker command (`webhook.fanout`, idempotency key `webhook.fanout:<event id>`) and emits one delivery event per matching active subscription** — one failing endpoint must never cause the same source event to be re-sent to the other subscribers.
- **Delivery to a subscription runs in its own lane** — a failing endpoint opens only its own lane, not every account's deliveries. Lane rules: see [Lanes](#lanes).
- **An account keeps at most 10 active subscriptions** — every matching event gets one delivery per active subscription, so the cap bounds that fan-out. `webhook.create` refuses an 11th with `webhook_limit`.
- **A delivery is retried with capped exponential backoff for about 9 hours (up to about 11 hours with jitter) and stops after 20 attempts** — the wait doubles up to one hour between tries, so an endpoint outage of several hours is survived. After 20 attempts the event becomes `failed` and waits for `event.retry`.
- **Delivery is at least once and out of order** — retries on timeouts and non-2xx responses can repeat an id, so consumers dedupe on `webhook-id` and read `time` instead of arrival order.
- **Non-2xx and timeouts throw and let the outbox retry with capped backoff** — silently dropping a delivery would make the at-least-once promise false.
- **A delivery that runs out of retries keeps its envelope; `event.retry { event_id }` (`api_key` or `operator`, scope `connections:write`) puts a `failed` event back in `queued` with a fresh budget, and any other state returns `retried: false`** — a dead endpoint must not lose the event for good.
- **`event.failed_list` pages failed events newest first with type, subject, lane, attempts and the first 200 characters of the last error, never the envelope** — operators find dead deliveries without reading personal data.
- **Internal events are never subscribable** — outbox commands and webhook delivery requests carry secrets or would loop the fan-out back into itself.
- **The event picker comes from the catalog through `event.list`** — a hand-copied panel list goes stale when a new public event ships.
- **Caller-supplied URLs are checked at save time and again at fetch time** — DNS and route ownership can change after a subscription is accepted.
- **One checked address is the address connected to** — a second lookup between validation and connect reopens DNS rebinding.
- **Private, loopback, link-local, CGNAT, documentation, benchmarking, reserved and multicast addresses and redirects are refused** — otherwise a subscription is an HTTP request primitive against the worker's own network.
- **Delivery is time-bounded: 3s for DNS and 10s for the POST (≤15s per delivery)** — deliveries share an outbox batch under a five-minute lease, so one hostile endpoint must not stall other accounts' work.
- **Response bodies are always consumed or cancelled** — an unread body holds a socket and TLS session open past the request.
- **The private-URL override is a dev flag only** — a production deployment that sets it reopens the SSRF hole the checks close.

## Lanes

A lane is a key on an outbox row. Webhook rows use `webhook:<subscription_id>`; ingestion rows use `ingest:<connection_id>`. A lane that keeps failing stops claiming its rows, and a probe tests it later.

- **A lane opens after 5 consecutive retryable failures; its rows are not claimed while it is open, so they keep their attempts** — a vendor outage must not burn every event's attempts while nobody is alerted.
- **After a cooldown of 15 minutes, doubling after each failed probe and capped at 6 hours, one row per due lane is claimed as a probe; success closes the lane** — the lane recovers without a human, and a dead endpoint is not hammered.
- **A claim batch never exceeds its limit: probes come first, and the regular claim uses only the capacity left; due lanes that do not fit stay open for a later batch** — probes must not push a batch past its size bound.
- **The lane records its probe's row id and lock time; only that row closes or reopens the lane, and a regular row finishing on an open lane changes nothing** — a stale row must not decide the lane's state.
- **A non-retryable failure never counts toward opening a lane** — a rejected payload is not an outage.
- **A webhook delivery counts toward its lane on 429, 5xx, timeout or network error; other 4xx do not** — a 4xx means the endpoint answered, so it is not down.
- **Public lane events carry no error text; `outbox_lanes.last_error` keeps only a code such as `upstream 503`, else `error`** — lane events leave the account, and error text can carry host data.
- **A caller with `connections:write` can resume a lane at any time (`lane.resume`)** — an operator can unblock a lane after a fix without waiting for the cooldown.
- **A claim re-derives lanes for queued rows that have none, and a row of a laned type without a lane is never claimed** — rows written by an older build during a cutover or rollback still hit the breaker.
- **Opening and closing each emit a public event; opening also logs a structured line** — an opened lane must be visible without a dashboard.

## Decisions

### Signed deliveries instead of a bespoke signature

- **Problem:** consumers need to verify a delivery and dedupe retries without asking Temari.
- **Choice:** Standard Webhooks headers (`webhook-id`, `webhook-timestamp`, `webhook-signature`) over the unchanged envelope, with a secret shown once.
- **Keep aligned:** the [consumer contract](../../apps/worker/src/WEBHOOKS.md), the worker signer and the subscription command.

### Fan-out in a worker command

- **Problem:** several accounts may subscribe to one event, and one bad endpoint must not hold the others hostage.
- **Choice:** the worker runs `webhook.fanout` as its own command with idempotency key `webhook.fanout:<event id>`; it turns each matching subscription into its own outbox event, and each delivery is then claimed, signed and retried independently.
- **Keep aligned:** the fan-out subscriber, the delivery subscriber, the idempotency key and the one-event-per-subscription rule above.

### Two-sided SSRF guard

- **Problem:** a URL accepted at signup can later resolve to an internal service, a redirect can move the request there after a safe check, and a rebinding host can change its answer between validation and connect.
- **Choice:** validate the URL when it is saved; at delivery resolve through the connection's own lookup, reject the whole answer if any address is blocked, and connect to an address from that answer; refuse redirects unless the dev flag is set.
- **Keep aligned:** the save-time check in `core`, the pinned lookup and dispatcher in `worker`, and the dev flag `WEBHOOK_ALLOW_PRIVATE` documented in `.env.example`.
