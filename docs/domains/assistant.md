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
- **Tools are the four command tools (`qualify`, `book_appointment`, `handoff`, `opt_out`) and the reads `find_slots`, `property_search`, `property_get`, `vocabulary_search`, `list_messages`, `search_messages`** — the model cannot write state outside the command path, while a read needs no command.
- **The message tools read the lead's own session through `lead.messages`, capped at 50 listed and 20 searched, body sliced at 500 characters** — the assistant is an actor with narrower schemas, never a private read of another lead's thread.
- **Stop tools are `handoff` and `opt_out`; a run takes at most six steps** — the run ends on a terminal decision instead of drifting into more tool calls.
- **A run replies with its own text through `message.reply`** — `internal` replies store as `sent`, external-channel replies as `queued` for the worker's lane; the model never writes a delivery state itself.
- **A run with no reply text hands the lead off** — a lead that got no answer needs a human.
- **A run that books a visit hands the lead off** — the appointment is the funnel's goal, and a human confirms the details from there.
- **`temari.message.received.v1` is the only inbound trigger** — the assistant is reachable at runtime again; there is no proactive first contact before the lead writes.
- **When an opt-out intent is open, only `opt_out` and `handoff` are available** — a pending baja must not get a sales reply while it is unresolved.
- **Handoff stops the assistant; only a human command resumes it** — a lead who gets a wrong answer is worse than one who waits for a person.
- **The assistant states only property facts a read tool returned in this run; a missing fact gets "an agent will confirm"** — inventory is the source of truth, and an invented price or feature breaks trust and may break consumer law.
- **Code guard: tool results never carry the private address unless the property reveals it** — privacy cannot depend on a prompt.
- **`property_get` reads available listings only, like `property_search`** — the lead-facing assistant never speaks about a listing it could not show, even by a known id.
- **Tool results carry stable keys with the account's labels** — the model reasons on keys and speaks the account's words.
- **Prompt instruction, not a code guard: `opt_out` runs only on a clear confirmation** — the code limits tools when an intent is open but cannot judge clarity; an ambiguous `BAJA` must hand off.
- **No prompt, conversation history or reply text goes to logs or `model_calls`** — leads' words and model output are private; the log keeps the model, tokens, latency, prompt version and status only.
- **The model id belongs to a [model slot](../glossary.md), never to code or env** — providers and models can be swapped per purpose without a release.
- **There is no hosted model key** — each account stores its own key; a run without a configured slot is skipped rather than billed to another tenant.
- **All secrets share one account-scoped registry, keyed by provider and label** — a new purpose needs metadata and a consumer, not a new table and four new commands.
- **Secrets are encrypted with `SECRETS_KEY` and only `last4`, version, rotation time and non-secret metadata are readable** — a query or an event must never expose ciphertext or the key.
- **Rotation replaces one ciphertext with a fresh IV and takes effect on the next run** — the worker resolves the slot per run, so no restart is needed; a run already in flight keeps the key it started with.
- **Removing a secret still bound to a slot is refused** — an explicit rebind is better than silently stopping an assistant.
- **CI evals use a mock model; a live run needs `EVAL_LIVE=1`** — prompt or model changes must be reproducible in CI and never spend money or call a vendor by accident.

## Decisions

### Lease, not row lock

- **Problem:** a model call spans many transactions; holding `FOR UPDATE` on the lead through it blocks the run's own `lead.qualify`, `lead.handoff` and release commands.
- **Choice:** claim `leads.assistant_run_id` with a TTL, fence every release by the run id, and let a failed claim throw so the outbox retries later.
- **Keep aligned:** [claim contract](../../packages/contracts/src/commands/assistant.ts), [claim handler](../../packages/core/src/commands/lead-assistant-claim.ts), [release handler](../../packages/core/src/commands/lead-assistant-release.ts), [run](../../apps/worker/src/assistant/run.ts), [conversations](conversations.md).

### Tools map to commands, with reads

- **Problem:** a model that writes state directly bypasses authorization and leaves no audit trail.
- **Choice:** back four tools with one command each (`qualify`, `book_appointment`, `handoff`, `opt_out`); the reads `find_slots`, `property_search`, `property_get` and `vocabulary_search` call read helpers, and `property_get` returns the container rollup. Stop on `handoff` or `opt_out` and cap steps at six.
- **Keep aligned:** [tool wiring](../../apps/worker/src/assistant/run.ts), [command contracts](../../packages/contracts/src/commands/assistant.ts), [command pipeline](../architecture.md).

### The owned conversation is the only channel

- **Problem:** every transport imposed its own limits on the agent, and with no transport the assistant had no way to answer at all.
- **Choice:** Temari owns one chat entity (`channel = internal`) and the agent answers there through `message.reply`. A transport adapts over the conversation later; the agent logic does not change when one lands.
- **Keep aligned:** [triggers](../../apps/worker/src/assistant/triggers.ts), [run](../../apps/worker/src/assistant/run.ts), [conversation rules](conversations.md), [memory](memory.md).

### Prompts and evals live with the code

- **Problem:** prompt churn and model drift turn quality into an untested deployment.
- **Choice:** version prompts in the worker, log the version with every call, and assert the command trail with a mock model in CI; live evals are opt-in.
- **Keep aligned:** [prompts](../../apps/worker/src/assistant/prompts.ts), [evals](../../apps/worker/src/assistant/evals/), [model call contract](../../packages/contracts/src/commands/assistant.ts).

### One secret registry, many providers and slots

- **Problem:** one key per account cannot serve several providers or several purposes, and one command set per secret type would duplicate authorization, RLS and rotation.
- **Choice:** `account_secrets` rows keyed by `(account_id, provider, label)` with `secret.*` commands/queries; `model_slots` binds `chat | images | audio | transcripts` to a secret id and model id. The worker resolves `modelFor(accountId, slot)` per run through a provider registry (`openai`, `anthropic`, `openai_compatible`); only `chat` has a consumer today.
- **BYOK mechanism:** the account secret holds the provider, the key and, for an OpenAI-compatible endpoint, `metadata.base_url`; the worker turns that into an AI SDK model client. A new provider is a package plus one registry entry.
- **The model id is account configuration, never code or env** — a slot row carries it, so a model swap needs no release; evals read `ASSISTANT_MODEL`.
- **shortcut: the provider registry grows by hand, move to discovery when a third provider lands.**
- **Keep aligned:** [secrets contract](../../packages/contracts/src/commands/secret.ts), [slots contract](../../packages/contracts/src/commands/model-slot.ts), [loader](../../packages/core/src/assistant/secrets.ts), [resolver](../../apps/worker/src/assistant/model.ts), [panel](../../apps/panel/src/features/settings/SecretsTab.tsx).

### Known limit: no backfill when a slot is missing

- **Problem:** skipped assistant events are marked done, so configuring a slot later does not replay turns that were skipped while the account had none.
- **Choice:** configure the secret and chat slot before expecting assistant replies; CI covers runs with a mock model, and the panel `/chat` page walks a lead through the owned conversation.
- **Keep aligned:** [triggers](../../apps/worker/src/assistant/triggers.ts), [panel chat page](../../apps/panel/src/pages/ChatPage.tsx).

### Known limit: auto-reply mail

- **Problem:** the `Auto-Submitted` header is not detected, so an auto-reply can trigger another assistant turn.
- **Choice:** rely on the eight-replies-per-24-hour budget to bound the loop; detect auto-replies when a pilot shows the problem.
- **Keep aligned:** [run](../../apps/worker/src/assistant/run.ts), [reply trigger](../../apps/worker/src/assistant/triggers.ts).
