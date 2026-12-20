# Memory

Terms are defined in [glossary](../glossary.md). The assistant keeps memory at two
scales. **In-session** memory is built; **long-term** memory is a design only and
must not be implemented without a milestone of its own.

## In-session memory (built)

- **The session, not a summary, is the record** — one conversation per lead holds every turn; the large-context model is the primary reason history is not truncated.
- **Compaction runs after every turn, not inside the model call** — `durableFacts` reads the lead's qualification, stage and assistant state as persisted at the end of the turn and returns short text fragments; `conversation.remember` appends them after each turn, so a fact stored early never waits for a threshold and a tool that changed a fact during the turn is captured. A turn stays one model request.
- **A run that finds the inbound already answered still compacts** — the reply commits before the fragments, so a failed append is repaired by the next run instead of waiting for another inbound; the reply itself is never sent twice.
- **Fragments are durable facts only** — budget, currency, zone, timing, property type, stage, a booked visit. Never chat text, never a model paraphrase.
- **Repeats are ignored** — `conversation.remember` skips a fragment already stored, so re-stating a fact every run is safe and idempotent.
- **The context builder reads the newest 50 fragments** — appended into the `<lead_data>` block as `memoria`, never into the system prompt, so a fragment stays data.
- **The prompt tells the model not to ask again** — a fact already in `memoria` is confirmed; re-asking is the failure this memory exists to prevent.

shortcut: deterministic fragment extraction, add a model summarizer when a session outgrows these fields.

## Long-term memory (design only, not built)

Goal: after a conversation ends, a subprocess reads it and stores what will still
matter to the next one. Nothing below exists in code.

- **Trigger** — a separate outbox consumer on `temari.lead.opted_out.v1`, `temari.lead.handed_off.v1` and session inactivity, so conversation analysis never blocks a reply.
- **Shape** — one row per lead and fact, account-scoped, with `source` (analysis version), `confidence` and `observed_at`. It is not session memory with a different name: session fragments die with the session's relevance, long-term facts survive it.
- **Read path** — the context builder merges long-term facts into `<lead_data>` beside `memoria`, newest and highest confidence first, capped.
- **Write path** — an `analysis.*` command, never a direct insert, because every write is a command (D1) and the audit trail is the only way to explain a bad memory.
- **Privacy** — analysis output is facts, not quotes; a lead's words are not stored a second time and never reach logs or `token_usage`.

## Keep aligned

- [fragment builder](../../apps/worker/src/assistant/memory.ts), [context builder](../../packages/core/src/assistant/context.ts), [remember command](../../packages/core/src/commands/conversation-remember.ts), [conversations](conversations.md), [assistant](assistant.md)
