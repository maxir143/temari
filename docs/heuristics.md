# Heuristics

These rules come from problems that recurred while building Temari. Each rule has the form: rule — why.

## Data and domain

- **Model canonical entities before mapping vendors** — location aliases took several commits to patch because canonical location IDs were never modeled.
- **One source of truth per state machine: one config, one transition function** — one status was terminal in one module and not in the other, because the transition logic was copied into several places.
- **Derived writes never bump `updated_at` or business status** — a sweep silently reactivated paused properties.
- **Snapshots for history, joins for current state** — activity logs that join live rows rewrite the past.
- **Phone numbers are stored in E.164, normalized once at ingestion, MX `+521` legacy included** — dedup and WhatsApp delivery both depend on it.
- **One currency per account; convert at read** — one currency column per display currency multiplied the money columns.
- **Don't add schema for a feature that does not exist yet** — tables added for a feature that did not exist were dropped soon after. The migration history grew from speculative schema.
- **Until launch, stored data is disposable: a schema change may drop non-canonical data or need a database reset, and no compatibility or data-migration code is written** — no customer data exists yet, and compatibility code outlives its reason.
- **Until launch, public commands and queries change in place and every in-repo caller moves in the same change** — there are no external integrators to protect; versioning now would carry dead shapes.
- **Core stores only what the brain and the app read; every other host field goes to `metadata`** — a host field in a typed column becomes a contract Temari must keep, and a host field in an internal bag leaks into the assistant.
- **Metadata is never read by core, the assistant, search or matching, and never travels in an event** — opaque data cannot change behaviour, and events stay small.

## Async and integrations

- **The side effect goes to the outbox in the same transaction, never "after" inline** — repair jobs (reconcile, orphan and zombie cleaners) were needed to fix lost or duplicated work.
- **Store raw first, then map; failures are `blocked` and replayable** — a mapping bug must never lose a lead.
- **Each inbound provider ID is an idempotency key** — provider webhooks retry, and duplicates were a constant fix.
- **Pulls with a time window need a cursor and an overlap** — an outage longer than a portal's pull window lost inquiries.
- **A per-lead lease before the assistant replies** — two inbound messages within seconds caused double answers.
- **Fail loudly: a partial failure is a failure** — a token rotation returned success after failed writes in some regions.
- **No secrets, URLs or JWTs in migrations or code** — a cron migration embedded a project URL and a public token.
- **RLS policies live in `schema.ts`; what drizzle cannot express lives in `src/db/security-pre.sql` / `security.sql`, applied around every migrate** — a squash must never drop tenant isolation.
- **SSRF check on every caller-supplied URL, at save time and at fetch time** — webhooks, imports and media fetches are all attacker-controlled.

## Assistant

- **Guardrails are code, not prompt text** — prompts drift. A deterministic policy layer does not.
- **Narrow the tool schema, not the prompt** — closed vocabularies in schemas stopped invented values in an agent.
- **Eval before you ship any prompt or model change** — model and prompt churn, with temporary diagnostic code and hardcoded prompt versions, needed evals and baseline snapshots to stop regressions.
- **Track tokens per account per day, and trace calls optionally with Langfuse** — daily totals show cost headroom for limits; opt-in traces add model, latency and prompt version without storing prompts or replies in the DB.
- **Handoff beats hallucination** — a lead who gets a wrong price is worse than a lead who waits 10 minutes for a human.
- **Opt-out wins over everything** — it is legal exposure in both markets and a WhatsApp number-quality risk.

## Scope and code

- **Wedge first: the assistant must convert leads before the CRM grows features** — flows, voice, RAG and billing added around an unproven core slow down the one feature that must prove itself.
- **A new feature must name the phase metric it moves** (`docs/vision.md`) — otherwise it waits.
- **One queue primitive** — separate queue tables for messages, steps, bulk sends and notifications each needed their own retry logic.
- **A package index exports capabilities, not storage internals** — Temari's core index let apps import tables, transactions and crypto directly; capability folders make the small surface enforceable.
- **One rule lives in one helper** — event source parsing, locale mapping and cursor encoding were copied across modules; a second copy drifts the moment the rule changes.
- **Configuration enters through one handler factory** — secrets key and private-URL flag were read in scattered handlers; apps now build one configured handler map.
- **Large writes go in bounded batches** — CSV import inserted one row and one event per statement, holding locks and parameter slots for the whole file.
- **A file over about 400 lines is a design smell** — very large webhook and orchestrator files hid all their bugs.
- **PGlite unit tests do not prove driver behavior; the real-stack panel e2e does** — `claimBatch` passed every PGlite test but returned no rows on postgres-js, because the result shapes differ. Prefer the query builder over raw `execute`.
- **A test encodes documented behavior and runs once at task end** — tests outside the test glob never ran; a test written from code only confirms the code.

## Panel UI

- **Irreversible removal of a named resource asks the user to type its name (`ConfirmDialog` `confirmText`)** — a removed key or webhook cannot come back: only ciphertext is stored and the value never leaves the account.
- **A blocked action says why and links to what blocks it** — a silently disabled "Quitar" sends users hunting for the model that still uses the key.
- **Row actions keep fixed slots; a state change swaps the label, not the layout** — buttons that appear or resize move the target under the cursor.
- **The panel offers ready-made profiles and a few easy choices; exact values, versions and expert settings live only in the API and MCP** — a new user starts in minutes, and power users lose nothing.
- **A panel save keeps every value it does not show** — a form that writes defaults silently erases tuning done through the API.

## Docs and memory

- **Docs hold rules and decisions; code holds facts** — versions, counts and paths in prose went stale.
- **A new entity, relation or transition updates model.md in the same change** — a diagram that drifts is worse than none.
- **Generated over written** — API reference, event catalog and MCP tools come from `contracts`.
- **Contract docs live next to the code they govern; concept docs live in `docs/`** — READMEs stayed useful because they sat beside their handlers.
- **200-line cap per doc, checked by a script** — the rule held only where nothing violated it, and several docs exceeded it.
- **A `shortcut:` comment is debt with a trigger, indexed by grep** — unindexed shortcut notes had no owner.
