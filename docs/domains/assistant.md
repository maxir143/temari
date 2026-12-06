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
- **Assistant context carries the last 20 messages, each capped at 2000 characters** — why: TODO(owner).
- **`find_slots` starts two hours out** — a visit booked minutes away cannot be honored.
- **`find_slots` returns at most 10 slots but the prompt offers at most 3** — why: TODO(owner).
- **An assistant lease lasts 180 seconds** — an expired lease is available again, so a stuck run does not block the lead forever.
- **Tools map to commands except `find_slots`, which only reads availability** — the model cannot write state outside the command path, while a read needs no command.
- **Stop tools are `send_reply`, `handoff` and `opt_out`; a run takes at most six steps** — the run ends on a terminal decision instead of drifting into more tool calls.
- **A refused `message.send` or a run with no terminal tool hands the lead off** — a lead whose reply cannot be delivered, or that got no answer, needs a human.
- **When an opt-out intent is open, only `opt_out` and `handoff` are available** — a pending baja must not get a sales reply while it is unresolved.
- **Handoff stops the assistant; only a human command resumes it** — a lead who gets a wrong answer is worse than one who waits for a person.
- **Prompt instruction, not a code guard: property facts are never stated; a property question gets "an agent will confirm"** — the prompt is the only check that the model does not price or describe inventory.
- **Prompt instruction, not a code guard: `opt_out` runs only on a clear confirmation** — the code limits tools when an intent is open but cannot judge clarity; an ambiguous `BAJA` must hand off.
- **No prompt, conversation history or reply text goes to logs or `model_calls`** — leads' words and model output are private; the log keeps the model, tokens, latency, prompt version and status only.
- **The model id belongs to a [model slot](../glossary.md), never to code or env** — providers and models can be swapped per purpose without a release.
- **There is no hosted model key** — each account stores its own key; a run without a configured slot is skipped rather than billed to another tenant.
- **All secrets share one account-scoped registry, keyed by provider and label** — a new purpose needs metadata and a consumer, not a new table and four new commands.
- **Secrets are encrypted with `SECRETS_KEY` and only `last4`, version, rotation time and non-secret metadata are readable** — a query or an event must never expose ciphertext or the key.
- **Rotation replaces one ciphertext with a fresh IV and takes effect on the next run** — the worker resolves the slot per run, so no restart is needed; a run already in flight keeps the key it started with.
- **Removing a secret still bound to a slot is refused** — an explicit rebind is better than silently stopping an assistant.
- **Gmail/Outlook OAuth are each account's BYO lead-email path; Resend stays internal for platform OTP** — no SMTP credential is needed in the account vault.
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

### One secret registry, many model slots

- **Problem:** one key per account cannot serve several providers or several purposes, and one command set per secret type would duplicate authorization, RLS and rotation.
- **Choice:** `account_secrets` rows keyed by `(account_id, provider, label)` with `secret.*` commands/queries; `model_slots` binds `chat | images | audio | transcripts` to a secret id and model id. The worker resolves `modelFor(accountId, slot)` per run; only `chat` has a consumer today.
- **Keep aligned:** [secrets contract](../../packages/contracts/src/commands/secret.ts), [slots contract](../../packages/contracts/src/commands/model-slot.ts), [loader](../../packages/core/src/assistant/secrets.ts), [resolver](../../apps/worker/src/assistant/model.ts), [panel](../../apps/panel/src/features/settings/SecretsTab.tsx).

### Known limit: no backfill when a slot is missing

- **Problem:** skipped assistant events are marked done, so configuring a slot later does not replay turns that were skipped while the account had none.
- **Choice:** configure the secret and chat slot before expecting assistant replies; CI covers runs with a mock model, and the simulator e2e verifies only the stored inbound message and transcript — no assistant run or reply.
- **Keep aligned:** [triggers](../../apps/worker/src/assistant/triggers.ts), [panel e2e](../../apps/panel/e2e), manual `/simulador` lead flow.

### Known limit: auto-reply mail

- **Problem:** the `Auto-Submitted` header is not detected, so an auto-reply can trigger another assistant turn.
- **Choice:** rely on the eight-replies-per-24-hour budget to bound the loop; detect auto-replies when a pilot shows the problem.
- **Keep aligned:** [run](../../apps/worker/src/assistant/run.ts), [reply trigger](../../apps/worker/src/assistant/triggers.ts).
