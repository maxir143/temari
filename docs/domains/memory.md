# Memory

Terms are defined in [glossary](../glossary.md). The assistant keeps memory at two
scales. **In-session** memory is built; **long-term** memory is a design only and
must not be implemented without a milestone of its own.

## In-session memory (built)

- **The [Lead card](../glossary.md) is the assistant's memory** — every reply recomputes one compact Spanish object from the owning tables (saved contacts, current qualification including rooms and bathrooms, linked homes, visits); home estado follows time (upcoming visit, else newest past visit result, else offered, else interested; an inactive home shows `ya_no_disponible` unless it has an upcoming visit), upcoming visits carry the full date with weekday, and the card is never stored; it replaces the old `memoria` fragments in `<lead_data>`.
- **The assistant no longer compacts qualification, stage or handoff state into fragments** — those values never expired, so an old budget stayed beside the new one; current values live on the card and the turn's writes are read from the tables on the next run.
- **`conversation.remember` and stored fragments stay** — another caller may still append short text fragments, and the card shows the newest five under `notas`, dropping the oldest first when the 1,500-character cap trims it; the assistant run writes only its booked-visit fragment after a booking, never qualification or state.
- **Team answers to open questions show on the card as `respuestas_del_equipo`, newest first, beside `notas`** — the team's answer is a fact a person confirmed, so the assistant reads it from the answered question instead of a fragment; the card and context hold only the newest five, as text, and it is data, never a prompt instruction; the answers have their own 1,500-character cap, so they never trim homes or notes, and `respuesta` is never cut because half an answer can say the opposite of the whole.
- **The context builder reads the newest 50 fragments** — the card takes the newest five for `notas`, always data, never part of the system prompt.
- **The lead log stays outside memory: the context carries only per-category counts and newest dates; contents arrive only in a reply run through `lead_history` after the history gate shows it and the model asks, and are never written into qualification, memory or the card** — a log entry can answer a returning lead's question, but it is context the lead's own words must point to, never stored as something the assistant remembers.
- **The prompt states the card as confirmed facts, never tasks** — the card states facts, never tasks; a list of missing data made the assistant ask instead of answer, so the card carries no `falta` section and the required fields stay only in the goal rules; the base line says saved lead data is already confirmed and never asked again, and two sentences join it only when they apply (never offer a `ya_no_disponible` home when the card has one; never claim to keep records or watch activity when the card has homes or past visits or the shown lead log adds that sentence).

## Long-term memory (design only, not built)

Goal: after a conversation ends, a subprocess reads it and stores what will still
matter to the next one. Nothing below exists in code.

- **Trigger** — a separate outbox consumer on `temari.lead.opted_out.v1`, `temari.lead.handed_off.v1` and session inactivity, so conversation analysis never blocks a reply.
- **Shape** — one row per lead and fact, account-scoped, with `source` (analysis version), `confidence` and `observed_at`. It is not session memory with a different name: session fragments die with the session's relevance, long-term facts survive it.
- **Read path** — the context builder merges long-term facts into `<lead_data>` beside the card's `notas`, newest and highest confidence first, capped.
- **Write path** — an `analysis.*` command, never a direct insert, because every write is a command (D1) and the audit trail is the only way to explain a bad memory.
- **Privacy** — analysis output is facts, not quotes; a lead's words are not stored a second time and never reach logs or `token_usage`.

## Keep aligned

- [fragment builder](../../apps/worker/src/assistant/memory.ts), [context builder](../../packages/core/src/assistant/context.ts), [lead history](../../apps/worker/src/assistant/lead-history.ts), [remember command](../../packages/core/src/commands/conversation-remember.ts), [conversations](conversations.md), [assistant](assistant.md)
