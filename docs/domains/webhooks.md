# Webhooks

Terms are defined in [glossary](../glossary.md). The delivery contract for
consumers is in [apps/worker/src/WEBHOOKS.md](../../apps/worker/src/WEBHOOKS.md).

## Rules

- **A subscription belongs to one account and names an HTTPS URL plus public event types** — an account must not be able to listen to another account's events.
- **The secret is returned once and stored encrypted** — a stored plaintext secret turns a database read into a delivery forgery key.
- **The body is the original event envelope and `webhook-id` is its `id`** — a consumer must be able to correlate a delivery with the event that caused it, not with an internal delivery job.
- **Appointment events carry nullable `lead_id` and `property_id`: `booked`, `updated` and `cancelled` may have neither, while `completed` carries `property_id` and a non-null `lead_id`; `updated` also carries `starts_at`, `ends_at` and `previous_starts_at`** — hosts distinguish a lead visit from busy time, know which property a visit is for and whether its time moved.
- **`temari.lead.handed_off.v1` carries `note` (nullable) and `repeat` (boolean): an assistant handoff of a lead already in `handoff` with a note — including a listening alert — emits one event with `repeat: true`, changes no state and sends no handoff text; any other repeat emits nothing** — hosts handle one event per alert instead of a duplicate handoff.
- **A host delivers replies from `temari.message.delivery_requested.v1`** — the event carries `channel` and nullable `service`, `body`, `attachments` (array of up to 10 media links `{ type: image|video|audio|web_page|file, url (https), text?, metadata? }`, empty when none), optional `subject`, the message's `ref_source` / `ref_id`, its `category` (null for a human send) and `activity_id` (the appointment for a visit reminder or rebook, else null); the host picks its template from the category, sends, reports with `message.delivery` keyed by the Temari `message_id`, and the resulting `temari.message.sent.v1` receipt carries `channel`, `service`, the refs and category without a body. `temari.message.withheld.v1` carries the same `body`, `attachments` (empty when none), `channel`, `service`, `category`, `activity_id`, `ref_source` and `ref_id` it would have delivered.
- **Signing follows Standard Webhooks: `v1,<base64 HMAC-SHA256>` over `id.timestamp.rawBody`** — a portable scheme lets consumers verify with a standard library and keeps replay within a timestamp tolerance.
- **A request for a lead's file is signed with the account's active subscription secrets, one `v1` signature per secret, over `id.timestamp.url`, and only on its first hop** — a host serving a private file can prove the request came from Temari without a second credential.
- **Fan-out runs in a separate worker command (`webhook.fanout`, idempotency key `webhook.fanout:<event id>`) and emits one delivery event per matching active subscription** — one failing endpoint must never cause the same source event to be re-sent to the other subscribers.
- **Delivery to a subscription runs in its own [lane](../glossary.md)** — a failing endpoint opens only its own lane, not every account's deliveries.
- **An account keeps at most 10 active subscriptions** — why: TODO(owner).
- **A delivery is retried with capped exponential backoff for about 9 hours (up to about 11 hours with jitter) and stops after 20 attempts** — why: TODO(owner).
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
