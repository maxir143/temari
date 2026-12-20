# Conversations

Terms are defined in [glossary](../glossary.md). A conversation is the **session**
Temari owns: one per lead, the whole thread in one row. `internal` is the channel with no
transport; whatsapp, sms and email adapt over it with a sender and stamp each message they write.

## Rules that hold

- **One session per lead** — `conversations` is unique on `(account_id, lead_id)`. The transport, not the session, decides where a message goes next.
- **The session carries the pin and the cutover mark** — `assistant_config_id` is the pinned version set once at creation (round-robin, see [assistant](assistant.md)) and `context_from` is written only by a repin or an overwrite; neither moves on its own.
- **The message carries the channel** — `messages.channel` is authoritative per message; `conversations.channel` is the session's first-seen channel, never rewritten — one session per lead means a second channel must not split the history.
- **Transport differences live in the entity** — `meta` (`max_body_chars`, `async_delivery`, `transport_ref`, and a route per channel) carries length, latency and provider thread. The agent reads messages, never channels.
- **A route is per channel and captured when the inbound arrives** — `meta.transport[channel] = { connection_id, address, transport_ref }` holds the connection, normalized address and provider thread that channel reached the lead on, so a mixed-channel lead answers each channel on its own connection and address instead of borrowing the session's first one. A message with no connection is unlaned: it is delivered with `connection_id: null`, so no lane gates it and there is no per-connection ordering guarantee.
- **Only `message.reply` opens an outbound message** — it stores every reply as `queued`; an external-channel reply also carries the channel's route in the same transaction, so the worker delivers it through that channel's sender, using the captured route, not the session's current fields.
- **Only `message.delivery` advances it** — a host receipt, provider receipt or worker dispatch result moves `queued → sending → sent → delivered → read`; `failed` is reachable from every status and is terminal, any other backward step is refused, and a message in `sending` is never resent automatically. `message.sent` / `message.failed` events carry the public truth.
- **Send window: `lead.ingest` and `message.receive` take an optional `reply_until` (ISO timestamp; latest value wins, absent leaves it unchanged); past it `message.reply` withholds every assistant send after the opt-out checks and emits `temari.message.withheld.v1` (`reason: window_closed`, `reply_until`, `body` the assistant would have sent), while a human reply is never gated** — channel rules belong to the channel owner, and no message is lost silently to a closed channel.
- **Only one dispatch claim runs a sender** — the worker claims a `queued` message to `sending` in one transaction that re-checks opt-out; a claim that loses sends nothing, and a retryable failure hands the claim back to `queued`.
- **A message's ref is the sender's id: own transports set `ref_source` = channel and `ref_id` = provider message id; a host sets its own** — one ref rule for every message.
- **An inbound with a ref already stored for the account is a retry and stores nothing** — transports retry.
- **Without a ref, retry safety is the `Idempotency-Key` header** — no row key can dedupe a refless message.
- **Receipts (`message.delivery`) are keyed by the Temari `message_id`** — the provider id is an inbound ref, not a receipt key.
- **One gate decides every send** — opt-out first (`forbidden`), trashed lead for an automated send, then an open opt-out intent for an automated send, then the send window for an automated send (withheld, not refused). A human reply is refused only by opt-out and by the session body cap.
- **Every inbound goes through `message.receive`** — it validates the connection, stores the message, writes the channel's route, touches `last_inbound_at` and emits `temari.message.received.v1`; that event is the assistant's only trigger.
- **A host sets its own ref on an internal inbound** — `message.receive` accepts `ref_source` / `ref_id` on `internal`; `lead.messages` returns them, and a stored ref is never interpreted as a channel rule.
- **Every reply queues; the host delivers the owned channel** — `message.reply` stores `queued` and emits no `message.sent` at write. On `internal` it emits `temari.message.delivery_requested.v1` (`lead_id`, `conversation_id`, `message_id`, `channel`, `body`, `ref_source`, `ref_id`); the host sends that body and reports back with `message.delivery` keyed by `message_id`. An external-channel reply emits `temari.message.outbound_requested.v1` for the worker instead.
- **Host receipts touch internal outbounds only** — `message.delivery` requires `leads:write`, and a non-system actor may update only an `internal` outbound; transport messages stay system-only. A `sent` or `delivered` receipt emits `temari.message.sent.v1` (refs, no body) and moves a `new` lead to `contacted`; `failed` emits `temari.message.failed.v1` (refs, no body) and never moves the funnel.
- **A caller-supplied connection must belong to the account, be active and carry the message channel** — a cross-account or mismatched connection is refused, and the owned channel carries none.
- **`assistantState: opted_out` blocks every send until a human runs `lead.opt_in`** — a final opt-out is a lead-level fact, not a per-channel setting.
- **An opt-out keyword is an intent, not an opt-out** — `message.receive` sets `optOutRequestedAt` and emits `lead.opt_out_requested`; only a human or the agent executes `lead.opt_out`.
- **`lead.opt_in` is the only exit from `opted_out`, moves it to `active` only, accepts `api_key` and `operator` actors only, and requires a reason** — reversing an opt-out is legal exposure in both markets.
- **`lead.opt_out_resolve` accepts `api_key` and `operator` actors only** — dismissing an opt-out request is a human decision.

## Transport adaptation points

A new transport adds a sender, not a data model. It adapts in three places only:

1. **Inbound** — resolve the lead from the address, then call `message.receive` with `channel`, `ref_source` = channel, `ref_id` = provider message id, the connection, the sender address and the provider thread; the session stores them as that channel's route.
2. **Outbound** — the worker subscriber to `message.outbound_requested` claims the message, calls the channel sender with the route the event carries and writes the result with `message.delivery`; failures stay in that transport (a retryable one retries the lane, a refusal fails the message). The `internal` channel has no sender: its `message.delivery_requested` event goes to the host, which sends and calls `message.delivery`.
3. **Session meta** — the transport writes its cap, async flag and thread id on the session before the first turn.

Channel rules (WhatsApp's 24h window and templates, a mailbox lease and cursor, a
provider timeout counted as ambiguous) belong to the channel owner and are not in the
agent and not in this doc.

## Send rules a real transport restores

- **When a provider call can time out, only one dispatch claim may move a message from `queued` to `sending`**, and a message already in `sending` is never resent automatically — a crash after the provider call is ambiguous; no duplicate is worse than a missing reply. With the fake senders the claim is the outbox row plus the `sending` write.
- **A send is retried automatically only when the provider proves it was not accepted**, and a provider HTTP call times out after 60 seconds; a timeout counts as ambiguous.

## Keep aligned

- [session helper](../../packages/core/src/conversations/conversation.ts), [message and conversation tables](../../packages/core/src/db/schema.ts)
- [memory](memory.md), [assistant state rules](assistant.md), [opt-out handlers](../../packages/core/src/commands/lead-opt-out.ts)
