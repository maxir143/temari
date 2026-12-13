# Conversations

Terms are defined in [glossary](../glossary.md). A conversation is the **session**
Temari owns: one per lead, the whole thread in one row. `internal` is the channel with no
transport; whatsapp, sms and email adapt over it with a sender and stamp each message they write.

## Rules that hold

- **One session per lead** — `conversations` is unique on `(account_id, lead_id)`. The transport, not the session, decides where a message goes next.
- **The message carries the channel** — `messages.channel` is authoritative per message; `conversations.channel` is the session's first-seen channel, never rewritten — one session per lead means a second channel must not split the history.
- **Transport differences live in the entity** — `meta` (`max_body_chars`, `async_delivery`, `transport_ref`, and `transport[channel]` for one provider thread per channel) carries length, latency and provider thread. The agent reads messages, never channels.
- **Only `message.reply` opens an outbound message** — it stores an `internal` reply as `sent` (the owned channel delivers on write) and an external-channel reply as `queued`; the worker delivers it on the `send:<connection_id>` lane through that channel's sender.
- **Only `message.delivery` advances it** — a provider receipt or the worker's dispatch result moves `queued → sent → delivered → read`; `failed` is reachable from every status, any other backward step is refused, and a message in `sending` is never resent automatically. `message.sent` / `message.failed` events carry the public truth.
- **A message is deduplicated by transport id inside its session** — a transport retry with the same `transport_message_id` stores nothing twice.
- **One gate decides every send** — opt-out first (`forbidden`), trashed lead for an automated send, then an open opt-out intent for an automated send. A human reply is refused only by opt-out and by the session body cap.
- **Every inbound goes through `message.receive`** — it stores the message, touches `last_inbound_at` and emits `temari.message.received.v1`; that event is the assistant's only trigger.
- **`assistantState: opted_out` blocks every send until a human runs `lead.opt_in`** — a final opt-out is a lead-level fact, not a per-channel setting.
- **An opt-out keyword is an intent, not an opt-out** — `message.receive` sets `optOutRequestedAt` and emits `lead.opt_out_requested`; only a human or the agent executes `lead.opt_out`.
- **`lead.opt_in` moves `opted_out → active` only, accepts user and api_key actors only, and requires a reason** — reversing an opt-out is legal exposure in both markets.
- **`lead.opt_out_resolve` accepts user and api_key actors only** — dismissing an opt-out request is a human decision.

## Transport adaptation points

A new transport adds a sender, not a data model. It adapts in three places only:

1. **Inbound** — resolve the lead from the address, then call `message.receive` with `channel`, `transport_message_id` and the body.
2. **Outbound** — the worker subscriber to `message.outbound_requested` calls the channel sender and writes the result with `message.delivery`; failures stay in that transport (a retryable one retries the lane, a refusal fails the message).
3. **Session meta** — the transport writes its cap, async flag and thread id on the session before the first turn.

Transport rules that come back with one (WhatsApp's 24h window and templates, a
mailbox lease and cursor, a provider timeout counted as ambiguous) are not in the
agent and not in this doc until a transport ships.

## Send rules a real transport restores

- **When a provider call can time out, only one dispatch claim may move a message from `queued` to `sending`**, and a message already in `sending` is never resent automatically — a crash after the provider call is ambiguous; a duplicate is worse than a missing reply. With the fake senders the outbox row is the only claim.
- **A send is retried automatically only when the provider proves it was not accepted**, and a provider HTTP call times out after 60 seconds; a timeout counts as ambiguous.
- **A WhatsApp reply outside 24 hours needs an approved template** — the window is the provider's rule, not our own timer.

## Keep aligned

- [session helper](../../packages/core/src/conversations/conversation.ts), [message and conversation tables](../../packages/core/src/db/schema.ts)
- [memory](memory.md), [assistant state rules](assistant.md), [opt-out handlers](../../packages/core/src/commands/lead-opt-out.ts)
