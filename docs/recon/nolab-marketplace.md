# Recon: `nolab-marketplace` (input to temari)

Read-only recon of `~/repos/_recon/nolab-marketplace`, `main` @ `b61f9be` (2026-12-02). Paths below are relative to that repo unless prefixed. Guesses are labelled. Source repo was not modified.

## 1. What it is and the stack

Production **real-estate marketplace + staff back office** for Mexico (`nolab.mx`) and Spain (`nolab.es`), two Next deployments sharing one Postgres and one integration worker (`docs/structure/system-design.md`, `docs/structure/infra.md`). Not a horizontal CRM SaaS: property publishing, buyer leads, owner accounts, valuations, Zoho/EasyBroker/Meta sync, and a staff-only AI assistant. Temari's brief (autonomous lead assistant, per-account Meta/Google lead ETL, WhatsApp/iMessage/Telegram/email/SMS sends) is **only partly present here** — see below.

| Concern | Reality (source) |
| --- | --- |
| Runtime | Node `24.x` (`package.json:5`, `.nvmrc`), TypeScript 5.9 strict + `typescript7` alias for typecheck (`package.json`). |
| Web | Next **16.4.6** App Router, standalone, Cache Components/RSC, React 19.2.4, next-intl 4.13.6 (`package.json`, `src/app/[locale]/`, `src/core/lib/i18n/`). `README.md:3` still says Next 15 / Node 22 — stale. |
| API | Public Elysia 1.4.29 mounted at `src/app/api/[[...slugs]]/route.ts`; domain routes in `src/server/routes/`; private writes are Server Actions (`docs/structure/system-design.md`). Extra GET handlers exist for maps/agent (`src/app/api/map/`, `src/app/api/agent/`). |
| DB | Postgres + PostGIS (`geometry(Point,4326)`, MultiPolygon) + `pg_trgm`; Drizzle 0.45.2 + `postgres` 3.4.9; code-first schema `src/core/db/schema/`, 106 SQL migrations in `src/core/db/migrations/`; no repository layer (`README.md`, `docs/structure/db.md`). |
| Auth | NextAuth 5 beta (`next-auth@5.0.0-beta.32`), Google OAuth + DB-held email OTP, JWT session (`src/auth.ts`, `src/core/db/schema/auth.ts`, `docs/structure/system-design.md`). Four-axis authorization (staff flag, module:action:scope permissions, row scope, page permissions) in `src/core/lib/{permissions,authorization,scope-guards,route-guards}.ts`. API keys = Bearer fallback, effective rights = key grants ∩ creator's live rights. |
| AI/LLM | Vercel AI SDK `ai@7.0.138`, `@ai-sdk/openai@4.0.92`, `@ai-sdk/otel`; OpenAI only; key + per-purpose model config in DB (`src/core/services/ai/config.ts`, `src/core/db/schema/integration-accounts.ts`). Uses text, vision, image generation and Decisions API for yes/no checks (`src/core/services/ai/text/`, `image/`). Every call logged in `ai_requests` (`src/core/services/ai/logging.ts`, `schema/ai-requests.ts`). Main feature is a **staff** agent (`src/core/services/ai/agent/`, `docs/structure/staff-agent.md`), not an autonomous lead chatbot. Lead automation is deterministic rules/matchmaking (`src/core/services/crm/rules.ts`, `src/core/services/matchmaking/`, `src/core/services/leads/`). |
| Queues | No broker: DB-backed transactional outbox + inbound receipt log, one drainer process (`src/core/services/integrations/queue/engine.ts`, `lanes.ts`, `worker.ts`); `FOR UPDATE SKIP LOCKED`, backoff, blocked/failed/aborted states (`docs/structure/integrations.md`). Scheduling (exchange rates, note reminders, next-contact retries, EasyBroker/Idealista pulls, media jobs, promo edges, notification emails) lives in the same worker (`src/core/services/integrations/worker.ts`). |
| Integrations | Zoho CRM (two-way leads/accounts, property push-only), EasyBroker (inventory), Meta (catalog), Idealista FTP lead pull, Strapi blog, Google Maps/Nominatim, vendor listing APIs, Google Calendar via per-user OAuth. Adapters under `src/core/services/integrations/`; per-user services under `src/core/services/user-services/`. **No WhatsApp/iMessage/Telegram/SMS gateway code found** — `whatsapp` appears as a logged interaction channel (`src/core/config/crm.ts:106`) and click-to-chat links (`src/core/components/WhatsappClickTracker.tsx`, `src/core/lib/phone-links.ts`); outbound messaging is email via AWS SES (`src/core/services/email/`). Treat a messaging gateway here as absent (high-confidence grep-based conclusion). |
| Infra/deploy | Terraform under `infra/` (agent never runs it); prod ECS Fargate: 2 web services + 1 worker on shared ALB, one RDS, S3 media/docs/**quarantine** bucket, SES, SSM Parameter Store, Lambdas for PDFs/images, Cloudflare edge, OTel/PostHog (`docs/structure/infra.md`, `docs/structure/analytics.md`). Manual dispatch `.github/workflows/cd-prod.yml`: dump prod → rehearsal on throwaway Postgres → migrate/build both sites → ECR → ECS rollout; no staging (`docs/structure/deploy.md`). CI `.github/workflows/ci.yml`; 512 `*.test.ts(x)` files, unit-only policy in `CLAUDE.md`.

Funnel mapping vs temari: lead stage is `new | contacting | appointment` (`src/core/config/crm.ts:13`) with `discarded_at`/`discard_reason` as an orthogonal "trash" marker (`src/core/db/schema/leads.ts`); deal stage is `negotiation | reserved | won | lost` (`src/core/config/crm.ts:29`), not proposal/legal. Events = `lead_interactions` (call/WhatsApp/email/SMS/in_person), `appointments`, `notifications`, `integration_events`/`inbound_events`, webhooks.

## 2. Architecture, boundaries and data model

**Boundaries.** `src/app/[locale]/` pages (RSC + client shell + `_components/`), `src/core/services/<domain>/{actions,services,pg-public-*}.ts`, `src/core/db/schema/<domain>.ts`, `src/server/` REST. Rules: private writes go through Server Actions with auth tier; public reads through Elysia or cached GET handlers; a GET is allowed for continuous pan/scrub reads because actions serialize per client (`docs/structure/system-design.md`). Vendor code never enters core services: inbound becomes a neutral patch, outbound a neutral event; deleting a vendor directory + registration must compile and need no data migration (`docs/structure/integrations.md` → "neutral core"). Side effects: one bounded after-response call, or outbox enqueue in the caller's transaction for fan-out/retry. Activity logs store stamped display snapshots, never live joins. `docs/structure/{services,errors,rsc,types,ui,libraries}.md` hold the rest.

**Core tables** (all in `src/core/db/schema/`): `users`, `api_keys`, `email_otp_codes`, `profiles`, `user_permissions`, `owner_accounts` (+members/contacts/documents/co-owners), `properties`, `property_listings`, `property_search`, `property_media/documents/files/price_history/reports/change_requests/lists`, `staff_properties`, `commissions`, `locations`, `zones`, `leads`, `lead_locations`, `lead_properties`, `lead_interactions`, `lead_activity_log`, `interest_submissions`, `deals`, `deal_documents`, `appointments`, `notes`, `document`, `media`, `notifications`, `notification_preferences`, `match_candidates`, `integration_accounts`, `integration_account_properties`, `integration_events`, `integration_refs`, `inbound_events`, `webhooks`, `webhook_subscriptions`, `user_service_accounts`, `appointment_calendar_events`, `agent_threads`, `agent_documents`, `agent_lead_requests`, `ai_requests`, `job_runs`, `media_rework_jobs`, `media_tag_jobs`, `valuations*`, `landing*`, `seo`. Barrel: `src/core/db/schema/index.ts`.

Key excerpts (trimmed to load-bearing columns; comments abbreviated):

```ts
// schema/properties.ts
propertiesTable = pgTable('properties', {
  id uuid().defaultRandom().primaryKey(),
  owner_account_id uuid().references(ownerAccountsTable),          // nullable until publish gate
  parent_id uuid().references(() => propertiesTable),              // container → units
  status propertyStatusEnum('status').default('DRAFT'),            // DRAFT|ACTIVE|PAUSED|CLOSED
  has_pending_changes boolean().default(false), is_public boolean().default(true),
  web_id_override, public_name_override, category text,
  description/amenities/characteristics/financials/release jsonb,
  owner_source text().default('nolab'), region text().default('mx'),
  publish_errors text[].default([]), publish_warnings text[].default([]),
  location_id uuid(), street, external_number, coordinates geometryPoint,
  cover_media_id, created_by, created_at, updated_at, deleted_at, ...
})
propertyListingsTable = pgTable('property_listings', {           // denormalized read projection
  property_id uuid().notNull().references(propertiesTable, {onDelete:'cascade'}),
  web_id varchar().notNull(), public_name, category, operation_type,
  price_min_mxn, price_max_mxn, canonical_min/max_value + currency,
  bedrooms_*/area_* ranges, location_id/country_id/state_id/city_id/neighborhood_id,
  owner_account_id, units jsonb (zod-validated snapshot), search_text, ...
})
```

```ts
// schema/leads.ts — stage is tiny by design; detail comes from real records
leadsTable = pgTable('leads', {
  id uuid(), stage text().default('new'), stage_changed_at,
  importance text(), discarded_at, discard_reason, reopted_in_at,
  next_contact_at, next_contact_note, next_contact_notified_at,
  user_id uuid().references(usersTable), name, email, email_tags[],
  phone, phone_country_code, phone_tags[],
  budget_min_mxn/budget_max_mxn + display budget_* + budget_currency,
  operation_type[], category[], usage, urgency, must_have_amenities[],
  criteria fields (bedrooms/area/parking/amenities/financing...),
  source text, assigned_agent_email varchar, attribution jsonb, region, tags[],
  deleted_at, ...
})
leadLocationsTable = pgTable('lead_locations', {lead_id, location_id}) // replaced uuid[]
// schema/lead-interactions.ts
leadInteractionsTable = pgTable('lead_interactions', {
  lead_id uuid().references(leadsTable), channel text(), answered boolean().notNull(),
  note, occurred_at, actor_email, ...
}) // channel ∈ call|whatsapp|email|sms|in_person (config/crm.ts)
// schema/appointments.ts
appointmentsTable = pgTable('appointments', {
  lead_id uuid().references(leadsTable), property_ids uuid[], host_email,
  starts_at, ends_at, mode, status text, rescheduled_from_id, note, deleted_at
})
```

```ts
// schema/owner-accounts.ts
ownerAccountsTable = pgTable('owner_accounts', {
  id uuid(), name, account_type text, person_type text, direct_deal boolean,
  status text().default('inactive'), region text().default('mx'), tags[],
  logo_media_id, created_by, deleted_at
})
ownerAccountMembersTable = pgTable('owner_account_members', {
  owner_account_id, user_id, role pgEnum('owner'|'member')
}) // active owner account stored on users; tenant = owner account
// schema/locations.ts
locationsTable = pgTable('locations', {
  id uuid(), name, name_norm, type pgEnum('COUNTRY'|'STATE'|'CITY'|'NEIGHBORHOOD'),
  coordinates geometryPoint, polygon geometryMultiPolygon,
  parent_id self-ref RESTRICT, mpath, web_id, web_id_override,
  country_code char(2), eb_name_override, eb_coords_override
})
```

```ts
// schema/notifications.ts — in-app + email work queue
notificationsTable = pgTable('notifications', {
  to_user_id uuid(), type text, message, severity pgEnum,
  entity_type text, entity_id uuid, read_at, dismissed_at, snoozed_until, emailed_at
})
// schema/integration-outbox.ts
integrationEventsTable = pgTable('integration_events', {
  entity_type text, entity_id uuid, event text, service text, account_key text,
  payload jsonb, status text().default('queued'), attempts, last_error,
  received_at, attempted_at, processed_at, deleted_at
})
integrationRefsTable = pgTable('integration_refs', {
  entity_type, entity_id, external_service, external_id,
  direction pgEnum('inbound'|'outbound'), metadata jsonb
})
// schema/integration-inbound.ts
inboundEventsTable = pgTable('inbound_events', {
  event_type text, service, origin pgEnum('webhook'|'manual_pull'|'scheduled_pull'),
  raw jsonb (verbatim), payload_hash, status, unmapped, entity_id, blocked_on, ...
})
// schema/webhooks.ts
webhooksTable = pgTable('webhooks', {name, url, token jsonb encrypted, token_last4, is_active})
webhookSubscriptionsTable = pgTable('webhook_subscriptions',
  {webhook_id, event text (CHECK against catalog), filters jsonb, is_active})
// schema/user-services.ts
userServiceAccountsTable = pgTable('user_service_accounts',
  {user_id, service text, credentials jsonb (encrypted refresh token), scope, status, config})
appointmentCalendarEventsTable = pgTable('appointment_calendar_events',
  {appointment_id, user_id, service, external_event_id, is_active})
// schema/deals.ts
dealsTable = pgTable('deals', {lead_id, property_id, stage text, amount/currency, reserved_on,
  contract_on, deed_on, loss_reason, closed_at, deleted_at,
  CHECK(stage <> 'lost' OR loss_reason IS NOT NULL)})
// schema/agent-threads.ts + ai-requests.ts
agentThreadsTable = pgTable('agent_threads', {user_id, focus_entity/focus_id, held jsonb,
  messages jsonb (AI SDK UIMessage[]), confirmed_calls jsonb, entities jsonb, stop_requested_at, ...})
aiRequestsTable = pgTable('ai_requests', {user_id, thread_id, operation, port, provider, model,
  status, error, latency_ms, tokens_in/out/cache_read, prompt, response, metadata})
```

## 3. What is worth reusing for temari

- **Schema conventions** — `docs/structure/db.md` + `src/core/db/schema/`: UUID PKs; `web_id` for public URLs vs UUID joins; soft delete on commercial rows; `text + CHECK` for human-editable taxonomies and `pgEnum` for closed machine states; `jsonb + zod` at read boundary (`parseUnitsSnapshot`); explicit FK strategies (RESTRICT for audit/commercial rows). Low cost, prevents migration churn.
- **Transactional outbox + inbound raw-first** — `src/core/db/schema/integration-{outbox,inbound}.ts`, `src/core/services/integrations/queue/{engine,lanes,status,service-limiter}.ts`, `docs/structure/integrations.md`. Exactly what temari needs for standardized outbound events and ETL ingestion: same-transaction enqueue, atomic claim, per-lane tuning, backoff/jitter, `blocked` vs `failed` vs `aborted`, dedupe by payload hash, refs table for external IDs. Copy the engine, not the 200-line Zoho mapping.
- **Neutral core / vendor adapters** — `src/core/services/integrations/zoho/`, `easybroker/`, `meta/`, `docs/structure/integrations.md`. Rule "deleting a vendor dir needs no data migration" is the right shape for Meta/Google lead ETL and multi-channel senders; adapters register lanes, core enqueues neutral events.
- **Webhooks as public event contract** — `src/core/db/schema/webhooks.ts`, `src/core/services/integrations/webhooks/{catalog,deliver,filters}.ts`. Domain event catalog + subscriptions + filters + one authenticated delivery lane; reusable for temari's "standardized outbound events".
- **Permissions** — `src/core/lib/{permissions,authorization,scope-guards,route-guards,key-access}.ts`, `docs/structure/system-design.md`. Four axes (identity/capability/row/UI) and API-key ∩ creator rights; reuse the model, shrink the catalog.
- **AI cost/safety plumbing** — `src/core/services/ai/{config,logging,pricing}.ts`, `src/core/services/ai/text/{prompts,base-adapter}.ts`, `src/core/services/ai/image/{prompts,url-guard}.ts`, `src/core/services/ai/agent/{prompt,registry,skills,run,outcome}.ts`. Reuse: per-purpose model config in DB; one `ai_requests` row per call with tokens/latency/prompt; SSRF guard on caller-supplied URLs; "narrow the tool schema, not the prompt"; per-focus skills loaded by permission; risk-gated writes via change requests; retryable turns with saved transcript. Prompts in `src/core/services/ai/text/prompts.ts` are strong examples of explicit output contracts and "never invent facts" wording.
- **Notifications/email** — `src/core/services/notifications/{notify,kinds,preferences,email,scheduler}.ts` + `schema/notification-preferences.ts`: kind catalog in code, snooze, at-most-once `emailed_at`, worker-driven email; SES adapter in `src/core/services/email/`.
- **Agent verification harness** — `scripts/agent-browser/{README.md,driver.ts,login.ts,replay.ts}`, `docs/structure/agent-browser.md`: replayable tapes, deterministic fixture seed with a final census, local-OTP login. Good pattern for proving temari's agent flows.
- **Deployment safety** — `.github/workflows/cd-prod.yml`, `docs/structure/deploy.md`: prod-copy rehearsal, backward-compatible migrations, expand/contract, pre-migrate snapshot, circuit breaker. Also `src/core/lib/stale-build.ts` (client on old build reloads).
- **Locale discipline** — `docs/structure/ui.md` + `src/core/messages/`: base `es` complete, `es-ES` and `en` as deltas with a unit test; helpful for MX/ES SaaS. Note next-intl files are `es.json`, `es-ES.json`, `en.json`.

## 4. What to drop or simplify

- **Marketplace-specific property machine**: container/unit/fractional aggregates, `property_listings` projection + `reconcileListings`, publish gate, `has_pending_changes`, promo windows, release dates, owner-source alliance/broker tags, price history, `search_text` folding, 8+ area ranges, exam-style characteristic catalog. Temari needs one property entity with a simple status.
- **Zoho/EasyBroker field authority, loop guards, teardown, curated sets, auto-sync rules, takedown snapshots** (`docs/structure/integrations.md` ~225 lines). Keep engine + refs; delete the vendor-specific policy unless a real partner requires it.
- **CRM funnel sync was already cut** ("Sales funnel: local at launch"); do not resurrect two-way stage sync for leads/deals/appointments. Keep neutral events only.
- **Valuations stack** (`schema/valuations.ts`, vendor fetches, comparables, OCR/PDF reports), `landing*`, `seo`, blog/Strapi, public map clusters, favorites, interest-submission funnels: marketplace growth features, not CRM core.
- **RBAC granularity**: 4 axes + Key Packs + Task Packs + page permissions + superuser allow-list + owner-account membership is heavy for a new SaaS. Start with tenant membership + 3 roles and server-side scope checks.
- **Dual currency / region overlays**: every money field has `*_mxn` plus display currency, conversion at write; MX/ES locale deltas, region-specific vocabulary, staff language exceptions. Keep one currency per workspace + display conversion at read if needed.
- **Over-preserved state**: `agentThreadsTable` keeps unused `status/closed_by` enums ("ponytail: sessions never close"), `media-rework-jobs` has a TODO-to-drop column, dead `'interest'` lead-relation enum value, `KEEP_UPDATED_AT` trigger dance, 106 stacked migrations. Start clean; do not inherit these compatibility scars.
- **Deep-module cost**: `docs/structure/staff-agent.md` (286 lines) and `src/core/services/ai/agent/` (~50 files) encode a huge staff-only agent. Temari's autonomous lead assistant is a different product; reuse safety primitives, not the property-focused skill catalog or MCP allow-list wholesale.

## 5. Recurring problems and traps seen

- **Churn hotspots (last 50 commits, `git log`)**: 25 `fix:` vs 22 `feat:`. Most-touched files: `src/core/messages/{es,en}.json` (19 each), `docs/domains/properties.md` (15), `src/core/services/properties/pg-properties.service.ts` (13), admin property actions/types (9/13), `src/core/db/properties-sweep.ts` (9), Zoho property mapper (6), agent `recon.ts`/`skills.ts`/`entities.ts`. Recent fixes: `fix/sweep-preserve-paused-closed-status`, `fix/amenity-backfill-union`, `fix/sweep-backfill-restore`, `fix/nol-39-pool-starvation`, `fix/zoho-import-correctness`, `fix/container-unit-pricing-fields`. Property publishing/sweeps, i18n and integration mapping are the expensive seams.
- **Docs drift is real**: `README.md:3,9` says Next 15/Node 22 while `package.json` is Next 16.4.6/Node 24. `README.md` links `docs/PONYTAIL-AUDIT.md`, which does not exist and has no git history. A `feat/docs-code-drift` commit exists; drift keeps returning.
- **Shared local infra**: `CLAUDE.md` says one DB/localstack/worker across worktrees; `scripts/{dev-server,dev-reap,worktree-setup}.sh` support this. Parallel agents can queue each other's jobs and share seeded data.
- **Migration traps**: `docs/structure/deploy.md` requires backward compatibility, no down migrations, expand/contract over releases, and no manual prod SQL. `pg_trgm` extension and `updated_at` triggers are hand-written migration SQL (`src/core/db/schema/locations.ts`, `properties.ts`). `KEEP_UPDATED_AT` exists because derived writes must not bump stamps; a class of bugs came from sweeps changing `updated_at`/status (`git log` fixes above).
- **Queue/partner traps** (`docs/structure/integrations.md`): single worker assumed by in-process serialization; EasyBroker has no dedup key → create with no ID is `blocked`, never auto-retried; duplicate web calls can exhaust Zoho's shared daily quota; Idealista uses a date window, so an outage longer than the window loses inquiries; bulk import/seed must disable the outbox; a webhook URL is re-checked for SSRF at save **and** send.
- **Local/dev traps**: `README.md` notes SSM/`aws-secrets.ts` ignores `AWS_ENDPOINT_URL` (Zoho calls hit real AWS locally); `useSession().update()` with no args is a silent no-op; `scripts/agent-browser/README.md` records Next dev serving stale route handlers, hydration-before-`waitFor`, hidden mounted dialogs, controlled-input fake events, webkit/chrome profile differences. `docs/structure/stale-build.ts` guards old chunks after deploy.
- **Known TODOs / deferred debt** (18 literal TODOs; 85 `ponytail:` comments): `src/core/services/user-services/connections.ts:58` (no calendar backfill), `src/core/services/notifications/kinds.ts:45` (`lead_assigned` deferred), `src/core/db/schema/media-rework-jobs.ts:51` (drop unused column next release), `src/core/db/schema/lead-properties.ts:23`, three duplicated `property-section-ui.tsx` TODOs, plus `docs/structure/integrations.md` admits vendor-sandbox unusable. `src/core/db/schema/agent-threads.ts` documents unused close-state enums.
- **AI traps** (`docs/structure/{ai,staff-agent}.md`, `scripts/agent-browser/README.md`): empty final answer after a saved write is logged as a model defect; model must never author IDs; closed vocabularies belong in tool schemas; a tool result is refused whole if too large (never truncated); Zoho/web text from the worker is Spanish-only because there is no locale in the worker; caller URLs need a fresh SSRF check per fetch.
- **E2E harness cost**: the browser README is ~200 lines of gotchas; flows are deliberately improvised, so failures are often harness artifacts (stale text, overlay links, portal selects, session expiry) rather than app bugs. Budget for this if copying the harness.

## 6. Agent docs and memory conventions — and how well they work

- `CLAUDE.md` is auto-injected project memory: 6-step feature workflow (plan → layered build → E2E gate capped at 3 rounds → ship on request → review rounds → green/stop), shared-local-infra warning, agent bans (no terraform; no manual migration edits; no build/lint/format; unit tests or typecheck once at task end), and a `next dev`-generated warning block telling agents to read `node_modules/next/dist/docs/` before coding. It is operationally strong: it prevents the expensive mistakes and matches `package.json` scripts.
- `docs/README.md` defines the doc system: only Language / Rules / Decisions; `GLOSSARY.md` is the sole definition site; `domains/` = one file per business entity, `structure/` = one per technical concern, `data-representations/` = Spanish non-technical walkthroughs, `tasks/` = gitignored scratch. Prescribed file shape: title + scope, `## Terms`, `## Rules` (rule — why), `## Decisions` (Problem / Choice / Keep aligned), `## Where to look` (directories, domain words). Hard rules: no code/SQL/config/paths/identifiers/versions/status/history/TODOs; 200-line cap; edit before create; docs are source of truth if code disagrees.
- Worked well: rule + "— why" lines make decisions enforceable (e.g. `docs/structure/integrations.md` neutral-core, single-drainer, raw-first; `docs/structure/system-design.md` four auth axes, async tiers; `docs/structure/deploy.md` migration/rollback). `docs/GLOSSARY.md` (445 lines, alphabetical, one definition per term) gives agents a shared vocabulary; `docs/domains/*.md` capture invariants (states, ownership, snapshots). Decisions are written as constraints a future change must respect, which is exactly useful memory. `docs/data-representations/*.md` give non-devs Spanish diagrams of lead/owner-file/integration-event flows.
- Did not work perfectly: cap violations (`docs/structure/staff-agent.md` 286, `docs/structure/integrations.md` 225, `docs/domains/properties.md` 331, `docs/domains/leads.md` 311; only GLOSSARY is exempt); the "never identifiers/paths/versions" rule is broken in several `structure/` files (e.g. `/api/mcp`, `.github/workflows/`); `README.md` drift and the missing audit doc show documentation is not automatically checked; a lot of operational knowledge lives in code comments (`85 ponytail:` notes) and `scripts/agent-browser/README.md` rather than `docs/`; the property/i18n churn shows rules did not stop repeated repair work.
- For temari: copy the **shape** (small glossary + one-file-per-entity/per-concern + rule-with-why + decision-with-keep-aligned + agent workflow in CLAUDE.md), but enforce it with a doc linter or CI check, keep decisions under ~200 lines, and put harness gotchas next to the harness, not in core docs.
