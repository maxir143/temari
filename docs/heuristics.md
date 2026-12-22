# Heuristics

These rules are for problems that kept recurring in nolab-marketplace, nolab-lambdas and axia-v2 (evidence in `docs/recon/`). Each rule has the form: rule — why.

## Data and domain

- **Model canonical entities before mapping vendors** — nolab-lambdas spent 5 successive commits on location aliases because canonical location IDs were never modeled.
- **One source of truth per state machine: one config, one transition function** — axia's `profiled` was terminal in one module and not in the other, and the transition logic was copied 4 times.
- **Derived writes never bump `updated_at` or business status** — marketplace sweeps silently reactivated paused properties (`fix/sweep-preserve-paused-closed-status`).
- **Snapshots for history, joins for current state** — activity logs that join live rows rewrite the past.
- **Phone numbers are stored in E.164, normalized once at ingestion, MX `+521` legacy included** — dedup and WhatsApp delivery both depend on it.
- **One currency per account; convert at read** — marketplace paid for `*_mxn` plus display-currency pairs on every money column.
- **Don't add schema for a feature that does not exist yet** — axia dropped tables 18 days after creating them. Its 408 migrations came from speculative schema.
- **Until launch, stored data is disposable: a schema change may drop non-canonical data or need a database reset, and no compatibility or data-migration code is written** — no customer data exists yet, and compatibility code outlives its reason.
- **Until launch, public commands and queries change in place and every in-repo caller moves in the same change** — there are no external integrators to protect; versioning now would carry dead shapes.
- **Core stores only what the brain and the app read; every other host field goes to `metadata`** — a host field in a typed column becomes a contract Temari must keep, and a host field in an internal bag leaks into the assistant.
- **Metadata is never read by core, the assistant, search or matching, and never travels in an event** — opaque data cannot change behaviour, and events stay small.

## Async and integrations

- **The side effect goes to the outbox in the same transaction, never "after" inline** — axia needed `reconcile-messages`, `find_orphan_conversations` and zombie-flow cleaners to repair lost or duplicated work.
- **Store raw first, then map; failures are `blocked` and replayable** — a mapping bug must never lose a lead.
- **Each inbound provider ID is an idempotency key** — Meta and WhatsApp retry webhooks, and duplicates were a constant fix in axia.
- **Pulls with a time window need a cursor and an overlap** — an outage longer than the marketplace's Idealista window lost inquiries.
- **A per-lead lease before the assistant replies** — two inbound messages within seconds caused double answers (axia `ai_processing_lock`).
- **Fail loudly: a partial failure is a failure** — lambdas token rotation returned 200 after failed writes in some regions.
- **No secrets, URLs or JWTs in migrations or code** — axia embedded a project URL and an anon JWT in a cron migration.
- **RLS policies live in `schema.ts`; what drizzle cannot express lives in `src/db/security-pre.sql` / `security.sql`, applied around every migrate** — a squash must never drop tenant isolation.
- **SSRF check on every caller-supplied URL, at save time and at fetch time** — webhooks, imports and media fetches are all attacker-controlled.

## Assistant

- **Guardrails are code, not prompt text** — prompts drift. A deterministic policy layer does not.
- **Narrow the tool schema, not the prompt** — closed vocabularies in schemas stopped invented values in the marketplace agent.
- **Eval before you ship any prompt or model change** — axia's model and prompt churn (`TEMP DIAGNOSTIC`, prompt-v11 hardcoded) needed evals and baseline snapshots to stop regressions.
- **Track tokens per account per day, and trace calls optionally with Langfuse** — daily totals show cost headroom for limits; opt-in traces add model, latency and prompt version without storing prompts or replies in the DB.
- **Handoff beats hallucination** — a lead who gets a wrong price is worse than a lead who waits 10 minutes for a human.
- **Opt-out wins over everything** — it is legal exposure in both markets and a WhatsApp number-quality risk.

## Scope and code

- **Wedge first: the assistant must convert leads before the CRM grows features** — axia built flows, voice, RAG and billing around an unproven core.
- **A new feature must name the phase metric it moves** (`docs/vision.md`) — otherwise it waits.
- **One queue primitive** — axia had 4 queues (`message_queue`, `step_executions`, `bulk_send_jobs`, `notifications`).
- **A package index exports capabilities, not storage internals** — Temari's core index let apps import tables, transactions and crypto directly; capability folders make the small surface enforceable.
- **One rule lives in one helper** — event source parsing, locale mapping and cursor encoding were copied across modules; a second copy drifts the moment the rule changes.
- **Configuration enters through one handler factory** — secrets key and private-URL flag were read in scattered handlers; apps now build one configured handler map.
- **Large writes go in bounded batches** — CSV import inserted one row and one event per statement, holding locks and parameter slots for the whole file.
- **A file over about 400 lines is a design smell** — axia's `whatsapp-webhook` (1,862 lines) and orchestrator (2,010) hid all their bugs.
- **PGlite unit tests do not prove driver behavior; the real-stack panel e2e does** — in M0, `claimBatch` passed every PGlite test but returned no rows on postgres-js, because the result shapes differ. Prefer the query builder over raw `execute`.
- **A test encodes documented behavior and runs once at task end** — axia's ~62 Deno tests were outside the test glob and never ran; a test written from code only confirms the code.

## Panel UI

- **Irreversible removal of a named resource asks the user to type its name (`ConfirmDialog` `confirmText`)** — a removed key or webhook cannot come back: only ciphertext is stored and the value never leaves the account.
- **A blocked action says why and links to what blocks it** — a silently disabled "Quitar" sends users hunting for the model that still uses the key.
- **Row actions keep fixed slots; a state change swaps the label, not the layout** — buttons that appear or resize move the target under the cursor.
- **The panel offers ready-made profiles and a few easy choices; exact values, versions and expert settings live only in the API and MCP** — a new user starts in minutes, and power users lose nothing.
- **A panel save keeps every value it does not show** — a form that writes defaults silently erases tuning done through the API.

## Docs and memory

- **Docs hold rules and decisions; code holds facts** — versions, counts and paths in prose went stale in all 3 repos.
- **A new entity, relation or transition updates model.md in the same change** — a diagram that drifts is worse than none.
- **Generated over written** — API reference, event catalog and MCP tools come from `contracts`.
- **Contract docs live next to the code they govern; concept docs live in `docs/`** — lambdas READMEs stayed useful because they sat beside their handlers.
- **200-line cap per doc, checked by a script** — the marketplace rule held only where nothing violated it, and four docs exceeded it.
- **A `shortcut:` comment is debt with a trigger, indexed by grep** — 85 unindexed `ponytail:` notes in the marketplace had no owner.
