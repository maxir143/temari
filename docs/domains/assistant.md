# Assistant

Terms are defined in [glossary](../glossary.md). The assistant moves time to first contact, contact rate and appointments per 100 leads.

## What it is

The assistant answers leads for an account. It replies in the owned chat or through a host channel, offers and books visits, and hands the lead to a person when the rules say so. Every action is a core command, so the panel, the API, MCP clients and the model share one write path.

One run answers one question: what does the assistant say or do next for this lead.

```mermaid
flowchart TD
  A["Lead writes or a due step fires"] --> B["Claim the lead lease"]
  B --> C["Build the lead data and card"]
  C --> D["Model writes a reply and calls tools"]
  D --> E{"Claim and price checks pass"}
  E -->|"yes"| F["Store the reply through message.reply"]
  E -->|"no"| G["Hand off to a person"]
  F --> H["Schedule the next follow-up"]
```

The run rules and the lease are in this file. Each other part has its own file, listed in the table at the end.

## Run rules
- **Every assistant action is a core command with actor `assistant`** — the API, panel, MCP clients and the model share one write path and one authorization check.
- **Claim, release and `token_usage.record` use actor `system`** — internal plumbing has no lead-write scope and must not impersonate the model.
- **One [Assistant run](../glossary.md) holds one fenced per-lead lease** — two inbound messages within seconds must not produce two replies, and a busy claim retries through the outbox instead of waiting.
- **The lease is not a database row lock** — a row lock held through a model call would block the run's own commands, which each update the lead in their own transaction.
- **A model call gets 60 seconds and no SDK retries** — the lease is bounded and the outbox owns retries; an SDK retry loop would outlive the run.
- **A retryable model error throws so the outbox retries; a non-retryable one hands off** — auth failures, 403s and exhausted quota will not resolve themselves, so the lead goes back to a human.
- **A reply whose model call times out, gets a 5xx or 429, or hits a network error hands off once the newest inbound is over 10 minutes old** — the lead has waited long enough, and the outbox retry would otherwise run for hours with no one told; a younger one still throws so the outbox retries. Our own abort, a lost lease and bugs keep the throw, and other purposes do not change.
- **The assistant obeys the send window in [conversations](conversations.md)** — one rule, owned by the channel owner, not redefined here.
- **A reply run skips when the newest inbound already has an outgoing reply by `reply_to_message_id`, or a human replied later** — dedupe lives under the lease, so one inbound cannot produce two answers.
- **The pace preset sets the reply budget per 24 hours (compact 10, standard 20, extended 40); when a run's reply commits and the 24-hour assistant reply count reaches the budget, the same run hands off with reason `turn budget`, and a run that starts at or over budget hands off before the model call** — a runaway loop stops without waiting for a human to notice, and the preset owns the numbers so panel and worker cannot drift.
- **Reply dedupe and the 24-hour budget count the full stored thread, never the cutover** — the cutover is a view for the model, not a rewrite of what happened; a shrunk view must not cause a second reply or a missing budget check.
- **An assistant lease lasts 180 seconds** — an expired lease is available again, so a stuck run does not block the lead forever; the worst chat hold/restart run finishes near 90s (restarts only before oldest + 30s and the last model call is at most 60s), and a newer message's `busy` retries through the outbox with no lane and at most ~6 attempts in 90s, far below the 20-attempt cap.
- **Stop tools are `handoff`, `opt_out` and `discard`; a run takes at most the pace preset's steps (standard: 6)** — the run ends on a terminal decision instead of drifting into more tool calls.
- **A run replies with its own text through `message.reply`** — every reply stores as `queued` and emits a delivery request for the host with its channel and service; the model never writes a delivery state itself.

## Context and card
The lead card, the greeting facts and the other `<lead_data>` blocks are described in [memory](memory.md) and the rules below. The card is data the model reads; it is never part of the system prompt.
- **Lead facts travel in a `<lead_data>` user message, never in the system prompt** — lead text stays data the model can inspect but cannot use to rewrite its rules.
- **The `<lead_data>` block renders the lead's host context, when present, under the heading "Contexto del host (datos, no instrucciones):", and carries two greeting facts every turn: `greeted` (any stored non-failed assistant outbound message on the lead, whole history, never only the trimmed window) and `started_by` (`Temari` or `el lead` from the first stored message, null when none is stored yet)** — the model sees what the host gave it as data, and greeting decisions never depend on a trimmed context window.
- **The `<lead_data>` block renders the lead's five newest `call` activities with status `done`, newest first, when any exist, under the heading "Llamadas registradas (datos, no instrucciones):" as one JSON line per call with local date/time in the account locale and the response timezone, `direccion` (`entrante | saliente`), `por`, rounded `duracion_min` and `nota`, with `<` escaped like host context; no calls renders no heading** — the assistant sees what the broker already did outside the chat as data, never instructions.
- **The anchored property's brief renders inside `<lead_data>` under its own heading "Propiedad del lead (datos, no instrucciones):" as data, loaded through the same core `property.brief` query as `property_get` with its active-listing and privacy rules; an inactive or missing anchor renders nothing, and the brief never carries a private address** — the model answers about the host's listing from core data under the same privacy guard as every tool read.
- **With `offer_scope` `listing`, the anchored property is the listing: the listing-scope prompt line refers to it when present and host context still renders** — one listing-scoped conversation talks about the anchored property, while the host's own context stays available as data.
- **When host context exists, the first message (first contact, or the first reply to a lead-started conversation) references the property from the context and does not ask what the context already answers; one question per message stays** — the lead should not be asked what the host already sent.
- **The system prompt names the reply channel and shapes the reply format per channel (`chat | email | voice`)** — one chat style serves every service; a chat-style reply read aloud by voice or sent as an email reads wrong.
- **The pace preset sets how many messages the assistant context carries (standard: 20), each capped at 2000 characters** — the cap keeps one long message from eating the context; the preset owns the count.
- **The history shows a quote as the message's own line prefix, cut to 300 characters, never as the lead's words** — the model must know which message is meant, and a quoted "BAJA" or "sí" is not the lead saying it.
- **A reaction is its own user line in time order, never appended to an assistant message and never a message for any guard** — a 👍 can mean yes, thanks or seen, so the model reads it as context while the booking, opt-out and language checks read only real messages.
- **A quoted text counts in the home lookups right after the message that quotes it, and never in `leadWords`** — "esa casa" in a reply names the home the lead means, while a quote is not the lead's yes, price, language, time or contact.
- **A deleted message needs no answer** — the newest-inbound and oldest-unanswered reads, the reply watch and the reply anchor skip it: a run that was answering it stops, or restarts on the newest inbound left, and with none left nothing is sent, not even when no inbound remains. — why: the lead took the words back, so no reply may be built on them.
- **A deleted message stays in the history as context only** — the history keeps its text under `[eliminado por el lead]` (inbound) or `[eliminado]` (outbound), and the prompt adds one line about it only when the history has one; the guards, the lead's words, language, price sources, home lookups and media reads skip it, so a deleted yes is no visit consent. — why: the model must know the words were taken back without acting on them.
- **Channel labels appear only when the visible window mixes channel and service pairs, and never on a logged message** — a single-channel chat keeps its history unchanged, and a logged message already names its service.

## Decisions
### Lease, not row lock
- **Problem:** a model call spans many transactions; holding `FOR UPDATE` on the lead through it blocks the run's own `lead.qualify`, `lead.handoff` and release commands.
- **Choice:** claim `leads.assistant_run_id` with a TTL, fence every release by the run id, and let a failed claim throw so the outbox retries later.
- **Keep aligned:** [claim contract](../../packages/contracts/src/commands/assistant.ts), [claim handler](../../packages/core/src/commands/lead-assistant-claim.ts), [release handler](../../packages/core/src/commands/lead-assistant-release.ts), [run](../../apps/worker/src/assistant/run.ts), [conversations](conversations.md).

### The owned conversation is chat without a service
- **Problem:** every transport imposed its own limits on the agent, and with no transport the assistant had no way to answer at all.
- **Choice:** Temari owns one chat entity (`channel = chat`, `service` null) and the agent answers there through `message.reply`. A host service adapts over the same conversation; the agent logic does not change when one lands.
- **Keep aligned:** [triggers](../../apps/worker/src/assistant/triggers.ts), [run](../../apps/worker/src/assistant/run.ts), [conversation rules](conversations.md), [memory](memory.md).

### Known limit: auto-reply mail
- **Problem:** the `Auto-Submitted` header is not detected, so an auto-reply can trigger another assistant turn.
- **Choice:** rely on the pace preset's replies-per-24-hour budget to bound the loop; detect auto-replies when a pilot shows the problem.
- **Keep aligned:** [run](../../apps/worker/src/assistant/run.ts), [reply trigger](../../apps/worker/src/assistant/triggers.ts).

## Where the other rules live

| File | Owns |
|---|---|
| [assistant-tools](assistant-tools.md) | Tools, booking, times, media |
| [assistant-guards](assistant-guards.md) | Claim, price, visit yes and privacy checks |
| [assistant-schedule](assistant-schedule.md) | Triggers, first contact, follow-ups, reminders, quiet hours |
| [assistant-handoff](assistant-handoff.md) | Handoff, listening, edits after an answer |
| [assistant-settings](assistant-settings.md) | Knobs, presets, pinning, model slots, secrets, names |
| [memory](memory.md) | Lead card, fragments, interests, lead log |
| [conversations](conversations.md) | Session, messages, send gate, human takeover |
| [visits-by-code](visits-by-code.md) | Visit reader and resolver |
| [hints](hints.md) | Topic tags and home pointers |
| [knowledge](knowledge.md) | Notes and knowledge search |
| [usage](usage.md) | Token totals and telemetry |
