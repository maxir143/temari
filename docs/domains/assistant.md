# Assistant

Terms are defined in [glossary](../glossary.md). The assistant moves time to first contact, contact rate and appointments per 100 leads.

## Rules

- **Every assistant action is a core command with actor `assistant`** — the API, panel, MCP clients and the model share one write path and one authorization check.
- **Claim, release and `model_call.record` use actor `system`** — internal plumbing has no lead-write scope and must not impersonate the model.
- **One [Assistant run](../glossary.md) holds one fenced per-lead lease** — two inbound messages within seconds must not produce two replies, and a busy claim retries through the outbox instead of waiting.
- **The lease is not a database row lock** — a row lock held through a model call would block the run's own commands, which each update the lead in their own transaction.
- **A model call gets 60 seconds and no SDK retries** — the lease is bounded and the outbox owns retries; an SDK retry loop would outlive the run.
- **A retryable model error throws so the outbox retries; a non-retryable one hands off** — auth failures, 403s and exhausted quota will not resolve themselves, so the lead goes back to a human.
- **Lead facts travel in a `<lead_data>` user message, never in the system prompt** — lead text stays data the model can inspect but cannot use to rewrite its rules.
- **First WhatsApp contact uses the `welcome` template with no model call** — outside the 24h window a free-form reply is not deliverable, so the template is the only first message.
- **A reply run skips when the newest inbound already has an outgoing reply by `reply_to_message_id`, or a human replied later** — dedupe lives under the lease, so one inbound cannot produce two answers.
- **At most eight assistant replies per lead in 24 hours; the next run hands off** — a runaway loop stops without waiting for a human to notice.
- **Tools map to commands except `find_slots`, which only reads availability** — the model cannot write state outside the command path, while a read needs no command.
- **Stop tools are `send_reply`, `handoff` and `opt_out`; a run takes at most six steps** — the run ends on a terminal decision instead of drifting into more tool calls.
- **A refused `message.send` or a run with no terminal tool hands the lead off** — a lead whose reply cannot be delivered, or that got no answer, needs a human.
- **When an opt-out intent is open, only `opt_out` and `handoff` are available** — a pending baja must not get a sales reply while it is unresolved.
- **Handoff stops the assistant; only a human command resumes it** — a lead who gets a wrong answer is worse than one who waits for a person.
- **Prompt instruction, not a code guard: property facts are never stated; a property question gets "an agent will confirm"** — the prompt is the only check that the model does not price or describe inventory.
- **Prompt instruction, not a code guard: `opt_out` runs only on a clear confirmation** — the code limits tools when an intent is open but cannot judge clarity; an ambiguous `BAJA` must hand off.
- **No prompt, conversation history or reply text goes to logs or `model_calls`** — leads' words and model output are private; the log keeps the model, tokens, latency, prompt version and status only.
- **The model id comes from config, never from code** — providers and models can be swapped per purpose without a release.
- **CI evals use a mock model; a live run needs `EVAL_LIVE=1`** — prompt or model changes must be reproducible in CI and never spend money or call a vendor by accident.

## Decisions

### Lease, not row lock

- **Problem:** a model call spans many transactions; holding `FOR UPDATE` on the lead through it blocks the run's own `message.send`, `lead.qualify` and release commands.
- **Choice:** claim `leads.assistant_run_id` with a TTL, fence every release by the run id, and let a failed claim throw so the outbox retries later.
- **Keep aligned:** [claim contract](../../packages/contracts/src/commands/assistant.ts), [claim handler](../../packages/core/src/commands/lead-assistant-claim.ts), [release handler](../../packages/core/src/commands/lead-assistant-release.ts), [run](../../apps/worker/src/assistant/run.ts), [conversations](conversations.md).

### Tools map to commands, with one read

- **Problem:** a model that writes state directly bypasses authorization and leaves no audit trail.
- **Choice:** back five tools with one command each (`send_reply`, `qualify`, `book_appointment`, `handoff`, `opt_out`); `find_slots` calls the `findOpenSlots` read. Stop on `send_reply`, `handoff` or `opt_out` and cap steps at six.
- **Keep aligned:** [tool wiring](../../apps/worker/src/assistant/run.ts), [command contracts](../../packages/contracts/src/commands/assistant.ts), [command pipeline](../architecture.md).

### WhatsApp first contact is a template

- **Problem:** the 24h customer-service window is closed for a brand-new lead, and a raw model reply cannot be delivered.
- **Choice:** the ingestion trigger sends `welcome` through Twilio Content SIDs with no model call; only a lead reply starts a model run.
- **Keep aligned:** [triggers](../../apps/worker/src/assistant/triggers.ts), [template resolver](../../packages/adapters/src/twilio/templates.ts), [conversation rules](conversations.md).

### Prompts and evals live with the code

- **Problem:** prompt churn and model drift turn quality into an untested deployment.
- **Choice:** version prompts in the worker, log the version with every call, and assert the command trail with a mock model in CI; live evals are opt-in.
- **Keep aligned:** [prompts](../../apps/worker/src/assistant/prompts.ts), [evals](../../apps/worker/src/assistant/evals/), [model call contract](../../packages/contracts/src/commands/assistant.ts).

### Known limit: no backfill when the model is unset

- **Problem:** the worker skips assistant jobs when `ASSISTANT_MODEL` or `OPENAI_API_KEY` is unset, and the outbox marks those events done.
- **Choice:** configure the model before enabling the assistant path; adding a key later does not replay skipped events. Smoke asserts the assistant only with both values set and calls the real `OPENAI_BASE_URL` endpoint; CI covers the path with mock-model unit tests.
- **Keep aligned:** [worker config](../../apps/worker/src/main.ts), [subscribers](../../apps/worker/src/subscribers.ts), [smoke](../../scripts/smoke.sh).

### Known limit: auto-reply mail

- **Problem:** the `Auto-Submitted` header is not detected, so an auto-reply can trigger another assistant turn.
- **Choice:** rely on the eight-replies-per-24-hour budget to bound the loop; detect auto-replies when a pilot shows the problem.
- **Keep aligned:** [run](../../apps/worker/src/assistant/run.ts), [reply trigger](../../apps/worker/src/assistant/triggers.ts).
