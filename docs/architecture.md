# Architecture

Terms are defined in `docs/glossary.md`. This doc sets out the system shape and the decisions a change must respect.

## Shape

```
   host: CRM, portal, omnichannel tool, apps
        │  API, MCP, signed webhooks
        ▼
  [ingestion] raw inbound record → mapping ──┐
                                             ▼
   panel ─┐                             ┌──────────┐
   API  ──┼──── commands ─────────────► │   core   │ ── state + events (1 tx) ──► webhooks
   MCP  ──┤                             └──────────┘
assistant ┘  (the assistant is just another actor)
```

Any host plugs in through the API, MCP and signed webhooks; no host gets special code. V1 ships no vendor senders or receivers: the host owns the channel. Temari talks on `internal`, emits `temari.message.delivery_requested.v1` for the host to deliver and takes receipts through `message.delivery`, which emits `temari.message.sent.v1` / `temari.message.failed.v1`. The conversation is Temari's own entity, one session per lead, and the assistant answers on it; a later SaaS layer adds vendor connectors as adapters over it and adds no agent logic. Lead and property intake is the CSV import and the public API commands. Outbound webhooks are Temari's own HMAC delivery, not a vendor channel. Dev-only fake senders (whatsapp, sms, email) remain in `adapters` with no credentials and no vendor HTTP.

Inbound a host calls `message.receive` on `internal` (optionally tagging the origin channel), or an adapted payload resolves the lead from the address and calls it. Outbound every reply is stored `queued`: `internal` emits `temari.message.delivery_requested.v1`, the host sends and calls `message.delivery`; an external-channel reply is delivered by a worker subscriber on the `send:<connection_id>` lane through that channel's sender and its receipt is written by `message.delivery`. Nothing counts as sent and no lead moves to `contacted` until `message.delivery` records `sent` or `delivered`.

- **Apps:** `api` (HTTP, MCP and webhook receivers), `worker` (outbox drainer and schedules), `panel` (optional private dev helper SPA), `landing` (static site).
- **Packages:** `core` (domain modules and commands), `contracts` (zod schemas for commands, queries and events; the only code panel and backend share), `adapters/*`.
- **Decoupling:** the panel talks to the public API only. Anything the panel can do, an API key or MCP client can do too. Headless is proven by the panel itself.
- **Worker wake-up:** an `outbox` insert notifies `temari_outbox`; the worker LISTENs and drains in parallel loops, and `POLL_MS` is the fallback for scheduled retries and lost notifications.
- **The panel is a private dev helper with no auth** — its Vite proxy injects the operator key server-side and the browser sends only `X-Account`; never expose it. Auth, sign-up and people are the host's layer.

## Core modules (deep: small interface, hidden side effects)

| Module | Interface (examples) | Hides |
| --- | --- | --- |
| identity | `account.create`, `apikey.issue` | operator bootstrap, scopes, key lifecycle, tenant scope |
| leads | `lead.ingest`, `lead.trash`, `lead.discard`, `lead.reopen`, `lead.handoff`, `lead.opt_out`, `lead.opt_in` | dedup, guarded stage, assignment, assistant trigger |
| deals (planned) | `deal.open`, `deal.advance`, `deal.lose` | stage rules, loss reason, activity creation |
| activities | `appointment.book`, `appointment.cancel`, `availability.set`; `activity.schedule`, `activity.log`, `activity.complete` (planned) | reminders, calendar sync, notifications |
| inventory | `property.upsert`, `property.get`, `property.list`, `property.brief`, `property.search`, `project.upsert`, `project.get`, `project.list` | ref dedupe, parent and project rules, financials, catalog-checked specs, inheritance, labeled agent payloads with privacy applied, media/document/party side effects |
| vocabulary | `vocabulary.set`, `vocabulary.reset`, `vocabulary.get` | base dictionaries, account overrides, lookup |
| conversations | `message.receive`, `message.reply`, `message.delivery`, `conversation.remember` | one session per lead, channel per message, opt-out gate, delivery state machine, session memory |
| assistant | `assistant.run(lead)`, `assistant.ask(prompt, scope)` (planned) | prompts, model routing, tools, guardrails, evals |
| ingestion | `source.connect`, `inbound.accept(raw)` | raw storage, hash dedup, mapping, replay |
| delivery | (no commands; consumes the outbox) | retries, backoff, lane breaker, webhook HMAC signing |

Rule: a caller sends one command and gets back a result plus the IDs it touched. A caller never writes an event or calls an external service directly.

The core facade exports capabilities, not storage. Tables, scoped transactions and row loaders stay inside `packages/core/src/<capability>/`; tests reach them through `@temari/core/testing` only.

## Command pipeline (one path for every actor)

1. Parse the input against the `contracts` schema. Validation stays at the trust boundary.
2. Authorize: actor + account + capability + row scope.
3. Run the handler in one DB transaction: read, decide, write state, append events to the outbox.
4. Commit and return. Every side effect happens after commit, in the worker.

An idempotency key is accepted on every command. Inbound webhooks derive it from the provider's IDs.

## Queries

Reads go through `executeQuery` in `core`, never raw from apps — one catalog, one scope check and one scoped transaction keep the panel, API and MCP clients on the same read path.

- **Queries omit metadata unless `include_metadata: true`; `metadata.get` returns only `{ id, metadata }`; `metadata.set` patches it on any entity** — large host payloads travel only when asked.

## Event envelope (public contract)

The envelope follows CloudEvents 1.0 field names, so consumers can use standard tooling:

```json
{
  "specversion": "1.0",
  "id": "018f7f10-7c1e-7000-8000-000000000001",
  "type": "temari.lead.stage_changed.v1",
  "source": "temari/accounts/018f7f10-7c1e-7000-8000-000000000002",
  "subject": "lead/018f7f10-7c1e-7000-8000-000000000003",
  "time": "2026-12-03T18:00:00Z",
  "data": { "lead_id": "018f7f10-7c1e-7000-8000-000000000003", "from": "new", "to": "contacted" },
  "temariactor": { "type": "assistant", "id": "assistant" },
  "temaricorrelation": "018f7f10-7c1e-7000-8000-000000000004"
}
```

- Versioning: event types are additive. A breaking change publishes a new `.vN`, and both versions are emitted for one deprecation window.
- Catalog: every event type has a zod schema in `contracts`. A webhook subscription cannot name a type that is not in the catalog.
- Delivery: at least once. Consumers dedupe on `id`. Signing is HMAC-SHA256 over the raw body plus a timestamp.
- **Every entity event carries `ref_source` and `ref_id`, null when absent, never metadata** — a host matches an event to its record without a query.

## Ingestion (raw first, map second)

1. Receive: CSV upload or API. Verify the caller, then store the payload verbatim as an inbound record (hash dedup).
2. Map: apply the account's mapping for that source (default mapping if none) to produce a command, usually `lead.ingest`.
3. Failure: an unmapped or invalid record stays `blocked` with the reason. It can be replayed after the mapping is fixed. Nothing is lost.
4. Custom transforms: mappings are declarative (field paths plus a small expression language such as JSONata). Arbitrary user code is out of scope. A user who needs code runs their own ETL and calls `lead.ingest` with the API.

## Assistant

- **It is an actor, not a subsystem with private access.** Its tools are the same commands with narrower schemas. Closed vocabularies live in the tool schema, not in the prompt.
- **A deterministic policy layer sits above the LLM:** opt-out, quiet hours for proactive messages, handoff state, a per-lead lease (one reply in flight), loop breaker, message budget per lead per day.
- **The model never authors IDs.** IDs come from tool results. Unknown facts produce "I'll confirm with an agent", never invented data.
- **Triggers are events:** `message.received` → the assistant answers on the owned conversation; `lead.ingested` → first contact; `appointment.booked` → schedules the 24h and 2h visit reminders; internal `assistant.due` (scheduled through the outbox `available_at`) → deferred first contact, follow-up, `visit_reminder` or `rebook` (reminders ride `assistant.due`, not a separate `activity.due`).
- **Everything is recorded:** prompts are versioned in the repo, model tokens are totalled per account per day with optional Langfuse traces for model and latency, and golden-conversation evals run in CI before any prompt or model change.
- **On-demand mode (planned):** `assistant.ask` lets a caller ask anything about their account. It runs with the caller's rights, and writes need confirmation.
- **The assistant context, property card and property brief never carry metadata or refs** — host data must not reach a lead.

## Data

- Postgres is the only stateful dependency in phase 0–1. The queue is the outbox table, not a broker. PostGIS waits until map search exists.
- Every tenant row has `account_id`. Access goes through one scoped transaction helper that sets `app.account_id`; RLS policies are the backstop: declared with `pgPolicy` in `schema.ts`, with `FORCE ROW LEVEL SECURITY`, grants and the role applied by `src/db/security*.sql` around every migrate. Tested: a query without scope fails ([RLS test](../../packages/core/src/conversations/rls.test.ts)).
- **Leads, properties, projects, activities, messages and accounts carry `metadata`, `ref_source` and `ref_id`** — one integration shape for every host.
- **`ref_source` and `ref_id` are set together or not at all** — half a ref cannot identify anything.
- **A ref is unique per account and entity kind, except on leads** — a host id names one record; leads dedupe by contact point and keep every source in `lead_external_refs`.
- **Metadata is any JSON object up to 16 KB serialized; a write merges shallowly: a sent key replaces, `null` deletes, an absent key stays** — partial updates and two hosts writing one entity must not wipe each other.
- IDs: UUIDv7 in the DB; prefixed IDs (`lead_…`) only at the API edge if wanted. `text + CHECK` for editable taxonomies, enums for machine states, jsonb + zod for flexible attributes (property features).
- Soft delete on commercial rows (planned). Migrations are forward-only and expand/contract. Schema changes must be backward compatible with the running build.

## Decisions

Each decision states the problem, the choice and what must stay aligned.

- **D1. One write path.**
  - Problem: axia had 101 edge functions that each wrote state their own way, and its status logic was duplicated in 4 places.
  - Choice: all writes go through `core` commands.
  - Keep aligned: UI, API, MCP and assistant never import the DB directly.
- **D2. DB outbox, one worker process drains in parallel loops.**
  - Problem: brokers and cron-to-HTTP added failure modes. axia needed zombie, orphan and rescue jobs.
  - Choice: a transactional outbox drained with `SKIP LOCKED`. This is proven in nolab-marketplace; no second drainer service.
  - Keep aligned: a side effect is never run inside a request.
- **D3. Neutral core, vendor adapters.** In v1 adapters hold mappings only (CSV, declarative inbound mapping); no vendor senders or receivers ship in v1. A later SaaS layer adds vendor connectors as adapters; `adapters/` holds them, `core` sees neutral shapes only.
  - Problem: Zoho, EasyBroker and Meta vocabulary leaked into the core in both nolab repos.
  - Choice: adapters translate at the edge.
  - Keep aligned: deleting an adapter directory compiles and needs no migration.
- **D4. Funnel stage ≠ assistant state.**
  - Problem: axia kept two status enums on one row with conflicting terminal flags.
  - Choice: two separate fields, and each has exactly one config source.
  - Keep aligned: the UI and the assistant read the same config.
- **D5. Contracts package is the API.**
  - Problem: docs drifted from code in all 3 repos.
  - Choice: OpenAPI, MCP tool schemas and the webhook catalog are generated from `contracts`.
  - Keep aligned: none of them are hand-written.
- **D6. No user code execution.**
  - Problem: a sandbox for user-supplied transforms is a security product of its own.
  - Choice: declarative mappings, or bring your own ETL through the API.
- **D7. Docker-only, cloud-agnostic.**
  - Problem: nolab was tied to AWS (SSM, SES, Lambda layers, ECS) and axia to Supabase.
  - Choice: each app ships as a Docker image; S3-API storage; vendor services only through adapters.
  - Keep aligned: `docker compose up` runs the whole system locally.
- **D8. Queue lanes with a circuit breaker.**
  - Problem: one shared outbox retries each event alone; a vendor outage burns every event's 20 attempts, and the work then sits with no live event and no alert (axia needed orphan and zombie cleaners for the same reason).
  - Choice: every outbox row may carry a lane (`ingest:<connection_id>`, `send:<connection_id>`, `webhook:<subscription_id>`). A lane opens after 5 consecutive retryable failures; its rows are not claimed while open, so they keep their attempts. After a cooldown (15 min, doubling per failed probe, max 6 h) one row per due lane with a claimable row is claimed as a probe; success closes the lane. A claim batch never exceeds its limit: probes come first and the regular claim only uses the remaining capacity; due lanes that did not fit stay open for a later batch. The lane records the probe's row id and lock time: only that row closes the lane or reopens it with a doubled cooldown, whether its failure is retryable or not. A regular row finishing on a non-closed lane changes nothing, and an ordinary non-retryable failure never counts toward opening a lane. A send whose outcome is unknown (the row stays `sending`) is acked but is never a success: it counts as a lane failure, so an ambiguous probe reopens the lane. A webhook delivery that fails with 429, 5xx, timeout or network error counts toward its lane; other 4xx do not. Public lane events carry no error text, and `outbox_lanes.last_error` keeps only a code such as `upstream 503`, else `error`. A claim re-derives lanes for null-lane queued rows, so old-build writes during cutover or a rollback still hit the breaker; a null-lane row of a laned type is never claimed before it has a lane. A caller with `connections:write` can resume a lane at any time. Opening emits a public event and emails the account email; closing emits a public event and only logs.
  - Keep aligned: `packages/core/src/outbox.ts` (claim/done/fail), `packages/core/src/commands/lane-resume.ts`, `packages/core/src/queries/lane-list.ts`, `apps/worker/src/lanes.ts` (probe and alert subscriber).
  - `outbox_lanes`, like `outbox`, has no RLS: the worker claims across accounts; `lane.list` and `lane.resume` filter by account in the scoped helper.
- **D9. The host's own agent operates Temari through MCP with an operator-issued key.**
  - Problem: agents (Claude and similar) must set up and operate a CRM end-to-end, while key secrets must survive a compromised or prompt-injected session; a panel-based key exchange adds a browser surface and a second credential kind.
  - Choice: an MCP endpoint on the API (`/v1/mcp`, `Authorization: Bearer tmr_...`) configured directly in the MCP client with a key issued by the operator over HTTP. There is no setup-key exchange: `setup.status` steps are derived from real account state, and the MCP guide and resources reference API commands only, never the panel. MCP never exposes `apikeys:write`, so a key secret never enters the LLM session; tool descriptions state the use case and when to call. The idempotency key is derived server-side from the key id, JSON-RPC request id, tool and canonical args.
  - Keep aligned: MCP tool generation mirrors the command route loops in `apps/api` and reads `COMMAND_ACCESS` instead of duplicating it; `apps/api/src/mcp.ts` omits `apikeys:write` commands, derives the idempotency key and serves the API-only English guide and resources; contract descriptions drive OpenAPI and MCP descriptions (D5).
