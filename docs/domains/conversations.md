# Conversations

Terms are defined in [glossary](../glossary.md). A conversation is the **session**
Temari owns: one per lead, the whole thread in one row. It is the only channel that
ships (`channel = internal`); every other transport adapts over it.

## Rules that hold

- **One session per lead** — `conversations` is unique on `(account_id, lead_id)`. The transport, not the session, decides where a message goes next.
- **Transport differences live in the entity** — channel and `meta` (`max_body_chars`, `async_delivery`, `transport_ref`) carry length, latency and provider thread. The agent reads messages, never channels.
- **The owned channel delivers on write** — `message.reply` stores an outbound message as `sent`. A transport queues it (`queued → sending → sent`) instead; nothing outside `message.reply` writes a delivery state.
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
2. **Outbound** — a worker subscriber to `message.received` (or a future `message.reply` hook) delivers the stored reply; failures stay in that transport.
3. **Session meta** — the transport writes its cap, async flag and thread id on the session before the first turn.

Transport rules that come back with one (WhatsApp's 24h window and templates, a
mailbox lease and cursor, a provider timeout counted as ambiguous) are not in the
agent and not in this doc until a transport ships.

## Send rules a transport must restore

- **Only one dispatch claim may move a message from `queued` to `sending`**, and a message already in `sending` is never resent automatically — a crash after the provider call is ambiguous; a duplicate is worse than a missing reply.
- **A send is retried automatically only when the provider proves it was not accepted**, and a provider HTTP call times out after 60 seconds; a timeout counts as ambiguous.
- **A WhatsApp reply outside 24 hours needs an approved template** — the window is the provider's rule, not our own timer.

## Keep aligned

- [session helper](../../packages/core/src/conversations/conversation.ts), [message and conversation tables](../../packages/core/src/db/schema.ts)
- [memory](memory.md), [assistant state rules](assistant.md), [opt-out handlers](../../packages/core/src/commands/lead-opt-out.ts)
