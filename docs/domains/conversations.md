# Conversations

Terms are defined in [glossary](../glossary.md). A conversation is the **session**
Temari owns: one per lead, the whole thread in one row. `internal` is the channel with no
transport; whatsapp, sms, email and voice are host transports Temari only tags.

## Rules that hold

- **One session per lead** — `conversations` is unique on `(account_id, lead_id)`. The transport, not the session, decides where a message goes next.
- **The session carries the pin and the cutover mark** — `assistant_config_id` is the pinned version set once at creation (round-robin, see [assistant](assistant.md)) and `context_from` is written only by a repin or an overwrite; neither moves on its own.
- **The message carries the channel** — `messages.channel` is authoritative per message; `conversations.channel` is the session's first-seen channel, never rewritten — one session per lead means a second channel must not split the history.
- **Transport differences live in the entity** — `meta` (`max_body_chars`, `async_delivery`, `transport_ref`, and a route per channel) carries length, latency and provider thread; the agent reads messages and one reply-channel hint, never transport rules.
- **The reply prompt names the channel `message.reply` will use and shapes its format per channel** — a WhatsApp-style reply read aloud on a call or sent as an email reads wrong; the run passes the lead's last inbound channel, else the session's.
- **A route is per channel and captured when the inbound arrives** — `meta.transport[channel] = { address, transport_ref }` is captured from `message.receive` (`lead_address`, `transport_ref`), so a mixed-channel lead answers on the address that channel reached it on; the route carries no `connection_id`.
- **`message.reply` stores every reply `queued` and emits `temari.message.delivery_requested.v1` on every channel** — the event carries `lead_id`, `conversation_id`, `message_id`, `channel`, `body`, `ref_source`, `ref_id`, `address` and `transport_ref` (the route captured for that channel, null when none), plus `subject` when the message has one and `attachments` (empty when none), so a host can deliver a reply on any channel without a Temari-side vendor path; Temari never calls a vendor.
- **`message.send_email` sends to the lead's known email address from any session channel under the same send gate as `message.reply`** — it addresses the session's email route, else the lead's first email contact (none is `invalid_input` `no_email`), stores an outbound `email` message `queued` with `meta.subject` and never `reply_to_message_id`, and emits `temari.message.delivery_requested.v1` with `channel: 'email'`, the address, the route's `transport_ref` and `subject`; the lead picks where to receive long information while the chat stays one session.
- **Only `message.delivery` advances it** — a host receipt moves `queued → sent → delivered → read`; `failed` is reachable from every status and is terminal, any other backward step is refused, so a receipt cannot resurrect a failed reply. `message.sent` / `message.failed` events carry the public truth.
- **Send window: `lead.ingest` and `message.receive` take an optional `reply_until` (ISO timestamp; latest value wins, absent leaves it unchanged); past it `message.reply` withholds every assistant send after the opt-out checks and emits `temari.message.withheld.v1` (`reason: window_closed`, `reply_until`, `body` the assistant would have sent), while a human reply is never gated** — channel rules belong to the channel owner, and no message is lost silently to a closed channel.
- **Attachments are links only — the host owns the files and their storage, and Temari never fetches media** — `message.receive`, `message.reply` and `message.log` accept up to 10 `{ kind: image|audio|video|file, url (https), mime?, name?, caption?, transcript? }`; `lead.messages` and the `temari.message.received.v1` / `temari.message.delivery_requested.v1` payloads carry them, and the assistant reads captions and transcripts only (audio transcription is the host's job).
- **Body is optional when at least one attachment is present** — `message.receive`, `message.reply` and `message.log` require a body or ≥1 attachment (`invalid_input` on `body` otherwise) and store `''` when the body is absent; a message with attachments and an empty body is still an inbound and triggers a reply run.
- **A message's ref is set by the host** — inbound and outbound messages carry the host's `ref_source` / `ref_id`; Temari stores them as a dedup ref, never as a transport rule.
- **An inbound with a ref already stored for the account is a retry and stores nothing** — hosts retry.
- **Without a ref, retry safety is the `Idempotency-Key` header** — no row key can dedupe a refless message.
- **Receipts (`message.delivery`) are keyed by the Temari `message_id`** — the provider id is an inbound ref, not a receipt key.
- **One gate decides every send** — opt-out first (`forbidden`), trashed lead for an automated send, then an open opt-out intent for an automated send, then the send window for an automated send (withheld, not refused). A human reply is refused only by opt-out and by the session body cap.
- **Every inbound goes through `message.receive`** — it stores the message, writes the channel's route, touches `last_inbound_at` and emits `temari.message.received.v1`; that event is the assistant's only trigger.
- **A host sets its own ref on an inbound** — `message.receive` accepts `ref_source` / `ref_id` on every channel; `lead.messages` returns them, and a stored ref is never interpreted as a channel rule.
- **Any actor with `leads:write` may report on any outbound message** — `message.delivery` takes a receipt for any channel keyed by the Temari `message_id`; a `sent` or `delivered` receipt emits `temari.message.sent.v1` (refs, no body) and moves a `new` lead to `contacted`; `failed` emits `temari.message.failed.v1` (refs, no body) and never moves the funnel.
- **`assistantState: opted_out` blocks every send until a human runs `lead.opt_in`** — a final opt-out is a lead-level fact, not a per-channel setting.
- **An opt-out keyword is an intent, not an opt-out** — `message.receive` sets `optOutRequestedAt` and emits `lead.opt_out_requested`; only a human or the agent executes `lead.opt_out`.
- **`lead.opt_in` is the only exit from `opted_out`, moves it to `active` only, accepts `api_key` and `operator` actors only, and requires a reason** — reversing an opt-out is legal exposure in both markets.
- **`lead.opt_out_resolve` accepts `api_key` and `operator` actors only** — dismissing an opt-out request is a human decision.
- **`message.log` records a message the host already sent or received outside this API** — api_key or operator only; it stores `logged = true` with status `sent` (outbound) or `received` (inbound), `created_at = occurred_at`, optional `meta.subject` and the actor, dedupes refs like `message.receive`, and emits no event.
- **A logged message is assistant context only** — it never moves the lead stage, `last_inbound_at`, a transport route, opt-out intent, send window or delivery state, and reply dedupe, the 24 h turn budget, follow-up staleness and greeting ignore `logged = true` rows so a manual email or call cannot silence the assistant.
- **A logged message never sets the session channel or suppresses first contact** — it is context, not a conversation turn.
- **The model reads logged messages in time order marked `[registrado por el corredor, <fecha local corta>, <canal>]`** — the marker tells it a human already acted outside the API, in context and `list_messages` / `search_messages` output.
- **Conversation tags live on the session as `conversations.tags`, a subset of `complaint | legal` defaulting to empty** — a tag lets a human spot a service complaint or legal matter; the chat stays the log. `conversation.tag { lead_id, tag }` accepts `assistant`, `api_key` and `operator`, is idempotent and creates the session when absent; `conversation.untag { lead_id, tag }` accepts only `api_key` and `operator` and clears the tag when the matter is resolved.
- **`lead.get` returns the session's `tags`, and `temari.lead.handed_off.v1` carries the current `tags`** — the panel shows the tag on the lead and a host receiving a handoff sees why a human should own it.

## Host transport

The host resolves the lead, calls `message.receive` with its channel, ref, `lead_address` and `transport_ref`, delivers every `temari.message.delivery_requested.v1` on the service it owns and reports with `message.delivery`. Channel rules (WhatsApp's 24h window and templates, provider timeouts) belong to the host, not to the agent or this doc.

## Keep aligned

- [session helper](../../packages/core/src/conversations/conversation.ts), [message and conversation tables](../../packages/core/src/db/schema.ts)
- [memory](memory.md), [assistant state rules](assistant.md), [opt-out handlers](../../packages/core/src/commands/lead-opt-out.ts)
