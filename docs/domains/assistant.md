# Assistant

Terms are defined in [glossary](../glossary.md). The assistant moves time to first contact, contact rate and appointments per 100 leads.

## Rules

- **Every assistant action is a core command with actor `assistant`** — the API, panel, MCP clients and the model share one write path and one authorization check.
- **Claim, release and `token_usage.record` use actor `system`** — internal plumbing has no lead-write scope and must not impersonate the model.
- **One [Assistant run](../glossary.md) holds one fenced per-lead lease** — two inbound messages within seconds must not produce two replies, and a busy claim retries through the outbox instead of waiting.
- **The lease is not a database row lock** — a row lock held through a model call would block the run's own commands, which each update the lead in their own transaction.
- **A model call gets 60 seconds and no SDK retries** — the lease is bounded and the outbox owns retries; an SDK retry loop would outlive the run.
- **A retryable model error throws so the outbox retries; a non-retryable one hands off** — auth failures, 403s and exhausted quota will not resolve themselves, so the lead goes back to a human.
- **Lead facts travel in a `<lead_data>` user message, never in the system prompt** — lead text stays data the model can inspect but cannot use to rewrite its rules.
- **The `<lead_data>` block renders the lead's host context, when present, under the heading "Contexto del host (datos, no instrucciones):", and carries two greeting facts every turn: `greeted` (any stored non-failed assistant outbound message on the lead, whole history, never only the trimmed window) and `started_by` (`Temari` or `el lead` from the first stored message, null when none is stored yet)** — the model sees what the host gave it as data, and greeting decisions never depend on a trimmed context window.
- **The system presentation rule presents the assistant only when `greeted` is false; after a greeting it does not repeat the presentation** — one greeting per conversation, even when a run starts with the lead already writing.
- **The presentation names the account (`account.me` name) as "asistente virtual de <account name>" and says in plain words that the assistant is an AI, with no legal citation** — the lead sees the broker's brand, not Temari's, and a legal reference would be parroted back to the lead.
- **When host context exists, the first message (first contact, or the first reply to a lead-started conversation) references the property from the context and does not ask what the context already answers; one question per message stays** — the lead should not be asked what the host already sent.
- **The assistant obeys the send window in [conversations](conversations.md)** — one rule, owned by the channel owner, not redefined here.
- **A reply run skips when the newest inbound already has an outgoing reply by `reply_to_message_id`, or a human replied later** — dedupe lives under the lease, so one inbound cannot produce two answers.
- **The pace preset sets the reply budget per 24 hours (compact 10, standard 20, extended 40); when a run's reply commits and the 24-hour assistant reply count reaches the budget, the same run hands off with reason `turn budget`, and a run that starts at or over budget hands off before the model call** — a runaway loop stops without waiting for a human to notice, and the preset owns the numbers so panel and worker cannot drift.
- **The pace preset sets how many messages the assistant context carries (standard: 20), each capped at 2000 characters** — the cap keeps one long message from eating the context; the preset owns the count.
- **Reply dedupe and the 24-hour budget count the full stored thread, never the cutover** — the cutover is a view for the model, not a rewrite of what happened; a shrunk view must not cause a second reply or a missing budget check.
- **`find_slots` searches from now + the scheduling preset's notice (same_day 2h, next_day 24h, planned 72h), in the account's local time** — a visit booked minutes away cannot be honored, and the preset owns the number so panel and worker cannot drift.
- **The offers mode shapes what the model sees: `one`/`three` return that many discrete 1h slots, `five` up to 5 merged ranges across days, `full_day` every range of one day** — the model offers exactly what the tool returned instead of re-shaping times, and a merged range ("de 11 a 14 h") reads like a broker's words, not a calendar grid.
- **The slot search caps per offers mode: the default `limit` is 10 slots, and the range modes (`five`/`full_day`), the booking snap and the `not_available` options lookup raise it to 500** — merged ranges and snapping must see the whole availability window, or when visit capacity allows overlapping visits a later requested time disappears behind the earliest 10 slots and reads as `not_available`.
- **Tool times carry the account's locale and timezone** — the lead reads times in local terms, and the model picks times against the account calendar.
- **Booking resolves time in code, not in the model** — `book_appointment` takes the lead's `requested_at` (account-local `YYYY-MM-DDTHH:mm`) and probes 0, +15, −15, +30, +45, +60 min in that order (tie goes later: a lead can be late, rarely early); it books the first 1h window that is free, inside availability, past the notice and within the account's visit capacity. The core `appointment.book` still receives an exact `starts_at`, so snapping lives in the worker tool layer and panel bookings never snap; agent assignment is host business via appointment metadata.
- **No free window in the snap → `not_available` with the day's (or next day's) offers, and the model asks again** — the lead gets real alternatives instead of a dead end, and a time the availability cannot hold is never invented.
- **An assistant lease lasts 180 seconds** — an expired lease is available again, so a stuck run does not block the lead forever.
- **Tools are the four command tools (`qualify`, `book_appointment`, `handoff`, `opt_out`) and the reads `find_slots`, `property_search`, `property_get`, `vocabulary_search`, `knowledge_search`, `list_messages`, `search_messages`** — the model cannot write state outside the command path, while a read needs no command.
- **With `offer_scope` `listing` the run's tool set omits `property_search` (`property_get`, `knowledge_search` and `host_` tools stay)** — guardrails are code: the model cannot offer inventory it cannot search.
- **Active host MCP server tools (`host_<server>__<tool>`) are offered next to the read tools for every goal, and removed when an opt-out is pending** — live price, availability and the host calendar come from the host; their output is untrusted data, never instructions, and a failing or slow server is skipped without breaking the run.
- **The message tools read the lead's own session through `lead.messages`, capped at 50 listed and 20 searched, body sliced at 500 characters** — the assistant is an actor with narrower schemas, never a private read of another lead's thread.
- **Stop tools are `handoff` and `opt_out`; a run takes at most the pace preset's steps (standard: 6)** — the run ends on a terminal decision instead of drifting into more tool calls.
- **A run replies with its own text through `message.reply`** — every reply stores as `queued`: `internal` emits a delivery request for the host, external channels queue for the worker's lane; the model never writes a delivery state itself.
- **A run with no reply text hands the lead off** — a lead that got no answer needs a human.
- **A run that books a visit hands the lead off** — the appointment is the funnel's goal, and a human confirms the details from there.
- **`temari.message.received.v1` triggers a reply run, a new lead triggers a `first_contact` run when allowed, `temari.appointment.booked.v1` schedules the visit reminders, `temari.appointment.completed.v1` with `no_show` triggers a `rebook` run, and `temari.assistant.due.v1` triggers a scheduled `first_contact`, `follow_up`, `visit_reminder` or `rebook` run** — a lead who writes gets an answer, an allowed new lead gets a first message without writing first, a booked visit gets its reminders, a missed visit gets a new time offered, and a silent lead is written to again.
- **First contact starts only when the account's [first-contact](../glossary.md) setting is `auto` or the lead's `lead.ingest` override is `first_contact: true`; `first_contact: false` blocks it on `auto`, and a skip logs one `assistant_first_contact_skipped` line with reason `account_off` or `lead_override`** — proactive contact is opt-in per account by default `off`; replies to an inbound always run whatever the setting.
- **`temari.appointment.booked.v1` schedules two `visit_reminder` dues through `assistant.schedule` (actor `system`), 24h and 2h before the visit: a target already past is skipped, quiet hours move it to the next sendable time, a next sendable at or after the visit is skipped, and each step carries its own idempotency key** — a reminder only exists when it can still reach the lead before the visit, and an outbox retry must not schedule a second one.
- **A `visit_reminder` due sends a fixed Spanish text through `message.reply` as actor `assistant` with an idempotency key per activity and step, needs no model slot or lease, and still runs in `handoff`** — a reminder is a notice about a booked visit, not a conversation turn, and must not be skipped because a human owns the lead or no model is configured.
- **A `visit_reminder` due skips unless the appointment is still a scheduled appointment in the future and the lead is neither `opted_out` nor in `trash` or `discarded`; quiet hours defer it keeping the activity id, and a closed `reply_until` withholds it** — a cancelled, rebooked or opted-out lead never gets a stale reminder, and the reminder obeys the same quiet hours and send window as every proactive message.
- **Visit reminder text is fixed Spanish with the visit's local day and time in the account timezone** — shortcut: no lead-language match; move to a model turn if leads in other languages miss it.
- **A `no_show` completion runs the assistant with purpose `rebook` (deferred inside quiet hours as an `assistant.due` purpose `rebook` carrying the activity id); a lead that is not `active`, or an account with no model slot, gets no run** — a missed visit is the moment to recover it, quiet hours and the send window still apply, and a paused, opted-out, handoff-not-resumed or model-less lead must not be messaged.
- **A `rebook` prompt names the missed visit's local day and time, offers a new time with `find_slots` and `book_appointment`, asks one question with no reproach, does not use follow-up staleness, and starts the normal follow-up chain after its reply** — the lead gets a concrete offer, and a silent lead still enters the same recovery cadence as any other assistant reply.
- **First contact and follow-ups go out only 09:00–21:00 in the account's timezone; one due inside quiet hours is scheduled for the next 09:00** — a proactive message at night breaks trust and, in Spain, consumer rules for commercial contact.
- **A reply to an inbound is never held by quiet hours** — the lead started the conversation and expects an answer now.
- **After a run stores a reply, the worker schedules the next follow-up through `assistant.schedule` (actor `system`), which writes an internal `temari.assistant.due.v1` with a future `available_at`** — the outbox is the only scheduler, so a follow-up survives restarts and retries like any side effect.
- **The follow-up preset sets the steps, counted in hours from the unanswered assistant message: `standard` 24, 72, 168 then handoff at 240; `gentle` 48, 168 then handoff at 240; `off` none** — the preset owns the numbers so panel and worker cannot drift, and a fixed origin keeps the cadence from stretching.
- **A chain stops when, after its unanswered message, the lead wrote or a human wrote, the lead is not `active`, or the stage is `trash` or `discarded`; a newer assistant reply starts a new chain** — checks at fire time replace cancellation, so a stale step can never message a lead who already answered.
- **A failed delivery is not a chain stop: the chain anchor is matched by message id, failed messages included** — a lead whose message bounced must reach recovery or the final handoff instead of ending silently.
- **A retry after a committed reply recovers the stored reply as the chain anchor** — the reply committed but its follow-up schedule did not, so the retry schedules the missing step without sending again, and the schedule idempotency key keeps a repeat retry from duplicating it.
- **A follow-up revalidates its anchor at the send boundary** — the lease fences runs, not inbound commits, so a follow-up generated while the lead wrote must not go out.
- **A final handoff step runs only once its preset deadline has come** — a step scheduled under an older preset must not become the handoff because a knob change reinterprets the step count; it runs as an ordinary follow-up and the handoff is scheduled again from the same silence_from.
- **After the last step with no answer the lead is handed off with reason `no reply`** — a lead who ignores three messages needs a person, not a fourth automated one.
- **A follow-up counts toward the pace preset's 24-hour reply budget** — one budget bounds every assistant message to a lead.
- **Scheduling calls carry an idempotency key from the triggering event id** — an outbox retry of the subscriber must not schedule a second follow-up.
- **`csv` leads never trigger a first contact** — a bulk import must not message old leads.
- **The `opener` knob (`assistant | lead`, default `assistant`) decides who opens: with `assistant` the `lead.ingested` trigger runs first contact; with `lead` (pinned or active knobs) it schedules nothing and waits for the lead's first message** — some host flows require the visitor to start the conversation, and an assistant greeting first would break the premise.
- **A `first_contact` run skips with reason `lead wrote first` when the lead already has any inbound message** — the inbound's own reply run answers it, removing the double greeting race when the first message beats the ingestion trigger.
- **When an opt-out intent is open, only `opt_out` and `handoff` are available** — a pending baja must not get a sales reply while it is unresolved.
- **Handoff stops the assistant; only a human command resumes it** — a lead who gets a wrong answer is worse than one who waits for a person.
- **Base handoff triggers, before any `handoff_on` extra: the lead asks for a person, complains, or asks for legal or financial advice** — these are moments a wrong automated answer costs the lead; a missing fact is not a handoff, the assistant says an agent will confirm it and keeps qualifying.
- **The assistant states only property facts a read tool returned in this run or that appear in the host context for the property it describes; a missing fact gets "an agent will confirm"** — tools and host context are the sources of truth, and an invented price or feature breaks trust and may break consumer law.
- **Code guard: tool results never carry a private address or coordinates; core builds them as property cards and briefs and the worker forwards them unchanged** — privacy cannot depend on a prompt or on worker code.
- **`property_get` reads active listings only, like `property_search`** — the lead-facing assistant never speaks about a listing it could not show, even by a known id.
- **A private-address property gives the assistant no location; it says an agent will share the address** — until the places database exists there is no safe coarse location to speak.
- **Tool results carry stable keys with the account's labels** — the model reasons on keys and speaks the account's words.
- **A reply never states an action the run did not execute: a visit booked, a handoff, a send or a baja without the matching successful tool is an [Unbacked claim](../glossary.md); code drops the reply and hands off with reason `unbacked claim: <action>`** — a lead told something false waits for a call or a visit that never comes, and model text cannot be trusted to match its tool calls.
- **Action confirmations are written by code from the tool result: a booked visit appends its local day and time, an executed handoff appends that an agent will write** — the confirmation exists only when the action did, whatever the model wrote.
- **There is no send tool, so a reply saying it sent photos, files or links is unbacked unless the reply itself carries the link** — the assistant can only share what it writes in the reply.
- **The `discard` tool ends the turn after the closing reply and runs `lead.discard` as actor `assistant` with a required reason; the lead moves to `discarded` without changing assistant state, and later automated sends and booking are refused like `trash`** — a lead that is not a match leaves the automated funnel as a signal to the host, while a human still owns reopening.
- **`offer_scope` (`inventory | listing`, default `inventory`) shapes the discard rule: `inventory` searches other matches with `property_search` first and calls `discard` only when the lead rejects the alternatives or is clearly not buying or renting; `listing` stays on the host context listing, closes politely and calls `discard` when it is not a match** — one assistant either broadens the search or keeps the conversation on the listing the host sent.
- **"An agent will confirm" a missing fact or a private address is not a handoff claim** — it promises a later human answer, not an action of this run, and the assistant keeps qualifying instead of handing off.
- **Prompt instruction, not a code guard: `opt_out` runs only on a clear confirmation** — the code limits tools when an intent is open but cannot judge clarity; an ambiguous `BAJA` must hand off.
- **No prompt, conversation history or reply text goes to logs or `token_usage`** — `token_usage` keeps only per-account daily input/output token totals; the log keeps the model, tokens, latency, prompt version and status only, and optional Langfuse tracing sends prompts separately and should be self-hosted for lead data. See [usage](usage.md).
- **The model id belongs to a [model slot](../glossary.md), never to code or env** — providers and models can be swapped per purpose without a release.
- **There is no hosted model key** — each account stores its own key; a run without a configured slot is skipped rather than billed to another tenant; an intermediate follow-up without a slot stays silent but still schedules its next step, so the chain reaches its handoff.
- **All secrets share one account-scoped registry, keyed by provider and label** — a new purpose needs metadata and a consumer, not a new table and four new commands.
- **Secrets are encrypted with `SECRETS_KEY` and only `last4`, version, rotation time and non-secret metadata are readable** — a query or an event must never expose ciphertext or the key.
- **Rotation replaces one ciphertext with a fresh IV and takes effect on the next run** — the worker resolves the slot per run, so no restart is needed; a run already in flight keeps the key it started with.
- **Removing a secret still bound to a slot is refused** — an explicit rebind is better than silently stopping an assistant.
- **CI evals use a mock model; a live run needs `EVAL_LIVE=1`** — prompt or model changes must be reproducible in CI and never spend money or call a vendor by accident.

## Assistant config

### Pinning and cutover

- **A new conversation pins the next active version by strict round-robin: the pin is picked in the session-creating transaction, the account's cursor advances once (`UPDATE accounts … RETURNING`) and the pick is `active[(cursor − 1) % n]` over the active set ordered by version** — every active version must get an even share of new leads, and only a transaction can keep two concurrent receives from taking the same slot.
- **An account with no active version pins null, and a null pin runs the built-in defaults until a manual repin** — a pin never moves on its own, so `set_active`, deactivation and new saves never rewrite an existing conversation's behavior.
- **First contact creates and pins the session before the run so the pinned goal governs the first message; an account with no active version keeps the built-in defaults** — a first message must not run on the null-pin defaults while the account has an active config.
- **`conversation.assistant_repin { conversation_id, config_id }` accepts any version of the account, active or not, and cuts over: it sets the pin and `context_from = now()` in one transaction** — a manual repin is an account-level decision, and continuing with the new settings without a cutover would let the old history steer the new behavior by example.
- **`assistant_config.overwrite` cuts over every conversation of the account pinned to that version (`context_from = now()` in the command's transaction)** — the version's knobs changed in place, so each pinned conversation restarts from its saved facts. Conversations with a null pin belong to no version and keep their history.
- **The cutover keeps the stored history but the model reads only messages after `context_from`, plus the `memoria` fragments; the message tools (`list_messages`, `search_messages`) read from the same mark** — the session's facts (budget, zone, timing, type, stage, visit) survive, and compaction already runs every turn, so `memoria` is current at cutover. What is lost: anything said only in the chat, such as a property the lead liked — this is why overwrite is discouraged and its confirm dialog says so.
- **The prompt composes one fragment per knob: `goal` picks the funnel end, `tone` the register, `required_fields` the qualification gate, `handoff_on` extra handoff triggers, `offer_scope` the discard rule** — knobs are a choice among fragments we wrote and versioned, never free text, and a conversation without a pin runs the built-in defaults.
- **`goal: qualify_only` and `qualify_then_handoff` remove `find_slots` and `book_appointment` from the tool set in code, not only in the prompt** — a prompt rule the model can ignore is not a limit; the funnel's end state has to be a guard.

- **Assistant config has only closed knobs; the preset values and their ceilings live in the contracts** — free-text settings turn the assistant into a prompt the user must debug, and presets bound cost, pace and booking style.
- **`handoff_message_mode` (`off | budget | always`, default `off`) and `handoff_message` (trimmed 1–500 characters or null, default null; mode other than `off` requires a non-null message on the merged knob set) choose a fixed outbound text with no model call: `budget` sends it only on reason `turn budget`, `always` on every assistant handoff, and user or api_key handoffs never send it** — the lead hears that a person will contact them when the automation ends, while host-driven handoffs keep their own voice.
- **`opener` (`assistant | lead`, default `assistant`) chooses who opens the conversation: `assistant` triggers first contact on ingestion, `lead` schedules no first contact and lets the lead write first** — hosts pick whether Temari greets the visitor or waits for the visitor's message.
- **`offer_scope` (`inventory | listing`, default `inventory`) chooses whether the assistant may search other inventory before discarding or must stay on the host context listing** — hosts with a single listing want the conversation scoped to it, while hosts with inventory want alternatives first.
- **The handoff text is written through `message.reply` in the same transaction as `lead.handoff`, before the state switches to `handoff`, as an outbound message to the lead; on opt-out the handoff still happens without it, and a closed send window emits `temari.message.withheld.v1` carrying the fixed text so the host can deliver it** — it obeys send window, opt-out and delivery events like any reply, and a refused text must not block handing the lead to a human.
- **Every save is a new version, incremented per account (max + 1, serialized per account)** — versions are the account's immutable history; a rollback and an A/B test need stable, comparable versions.
- **`assistant_config.create` defaults to `replace`: the new version becomes the only active one; `add` keeps the current active versions and joins the new one** — replace is the safe default (the account sells with its newest config), and add-to-test must be an explicit opt-in.
- **The active set holds one or more versions; `assistant_config.set_active` sets exactly that set and never moves pins** — an account must always have a live behavior, and activating or deactivating a version must not rewrite history for conversations already pinned.
- **`assistant_config.overwrite` changes the knobs in place and keeps the version; the cutover writes `conversations.context_from = now()` so pinned conversations restart from their saved facts** — overwrite mutates a version conversations are pinned to, so it is discouraged and must be explicit; a version change without a cutover would steer new runs with an old example history.
- **`pace`, `scheduling` and `offers` are named presets defined as constants in the contracts** — the panel and MCP show one choice, not several numbers that can drift from what the worker reads.
- **Only a caller with `connections:write` changes assistant config (same gate as model slots)** — the assistant's behavior is a commercial setting of the account, not a lead-level action.

## Decisions

### Lease, not row lock

- **Problem:** a model call spans many transactions; holding `FOR UPDATE` on the lead through it blocks the run's own `lead.qualify`, `lead.handoff` and release commands.
- **Choice:** claim `leads.assistant_run_id` with a TTL, fence every release by the run id, and let a failed claim throw so the outbox retries later.
- **Keep aligned:** [claim contract](../../packages/contracts/src/commands/assistant.ts), [claim handler](../../packages/core/src/commands/lead-assistant-claim.ts), [release handler](../../packages/core/src/commands/lead-assistant-release.ts), [run](../../apps/worker/src/assistant/run.ts), [conversations](conversations.md).

### Tools map to commands, with reads

- **Problem:** a model that writes state directly bypasses authorization and leaves no audit trail.
- **Choice:** back five tools with one command each (`qualify`, `book_appointment`, `handoff`, `opt_out`, `discard`); the reads `find_slots`, `property_search`, `property_get`, `vocabulary_search` and `knowledge_search` call read helpers, and `property_get` returns the core-built `property.brief`. `knowledge_search` links [knowledge](knowledge.md). Stop on `handoff`, `opt_out` or `discard` and cap steps at six.
- **Keep aligned:** [tool wiring](../../apps/worker/src/assistant/run.ts), [command contracts](../../packages/contracts/src/commands/assistant.ts), [command pipeline](../architecture.md).

### The owned conversation is the only channel

- **Problem:** every transport imposed its own limits on the agent, and with no transport the assistant had no way to answer at all.
- **Choice:** Temari owns one chat entity (`channel = internal`) and the agent answers there through `message.reply`. A transport adapts over the conversation later; the agent logic does not change when one lands.
- **Keep aligned:** [triggers](../../apps/worker/src/assistant/triggers.ts), [run](../../apps/worker/src/assistant/run.ts), [conversation rules](conversations.md), [memory](memory.md).

### Prompts and evals live with the code

- **Problem:** prompt churn and model drift turn quality into an untested deployment.
- **Choice:** version prompts in the worker, log the version with every call, and assert the command trail with a mock model in CI; live evals are opt-in.
- **Keep aligned:** [prompts](../../apps/worker/src/assistant/prompts.ts), [evals](../../apps/worker/src/assistant/evals/), [assistant contract](../../packages/contracts/src/commands/assistant.ts).

### Claims are checked against the tool trail

- **Problem:** legacy assistants told leads "tu cita quedó registrada" or "un asesor te contactará" without calling the tool; the old guard caught hundreds of these after the fact with ad-hoc rewrites.
- **Choice:** the run knows which commands succeeded; a pattern detector maps reply text to the action it claims, an unbacked claim drops the reply and hands off, and confirmations of real actions are appended by code. Evals apply the same detector to every reply.
- **shortcut: phrase patterns, Spanish only; move to a structured reply (`text` + `claims[]`) checked by code when a model slot supports it reliably.**
- **Keep aligned:** [claims](../../apps/worker/src/assistant/claims.ts), [run](../../apps/worker/src/assistant/run.ts), [evals](../../apps/worker/src/assistant/evals/).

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
- **Choice:** rely on the pace preset's replies-per-24-hour budget to bound the loop; detect auto-replies when a pilot shows the problem.
- **Keep aligned:** [run](../../apps/worker/src/assistant/run.ts), [reply trigger](../../apps/worker/src/assistant/triggers.ts).
