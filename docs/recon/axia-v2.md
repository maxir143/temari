# AXIA v2 — recon for temari

Source: `~/repos/_recon/axia-v2` (HEAD `176ce02`, read-only). Snapshot counts: **101** edge functions with `index.ts`, **408** SQL migrations (2025-12 → 2026-06), **96 tables + 3 views** in `src/integrations/supabase/types.ts`, **261** components, **84** hooks. Where the repo docs disagree with code, code wins and the drift is noted in §5.

## 1) What it is and the stack

AXIA is a Spanish-first, B2B real-estate lead-automation SaaS: per-tenant WhatsApp/voice AI agents qualify leads, search a property catalogue and book visits. Hierarchy is `accounts` (tenant/billing) → `workspaces` (data isolation) → users via `user_workspaces` + `user_workspace_roles`; `profiles` mirrors `auth.users` (`supabase/migrations/20251224164039_...sql`). See `README.md`, `AXIA-COMPLETE-DOCUMENTATION.md`.

| Layer | Reality (source) |
|---|---|
| Frontend | SPA React 18.3 + TypeScript 5.8 + Vite 5.4, Tailwind 3.4 + shadcn/Radix, react-router-dom 7.12, @tanstack/react-query 5.83, Recharts, framer-motion, lucide; `package.json`, `src/App.tsx` (~30 routes). |
| Backend | Supabase Edge Functions (Deno, `https://deno.land/std@0.168.0/http/server.ts`, `npm:@supabase/supabase-js@2`), grouped by folder: agent chat, WhatsApp, Retell/voice, flows, Zoho, Stripe, notifications, eval/observability (`supabase/functions/*/index.ts`). No separate Node server. |
| DB | Supabase/Postgres, RLS on tenant tables, SECURITY DEFINER helpers (`get_user_workspaces`, `has_workspace_role`), RPCs for queue claiming/dedup, Supabase Realtime (`src/hooks/useMessagesRealtime.ts`). PostgREST 14.1 types are generated into `src/integrations/supabase/types.ts` (7,915 lines). |
| Auth | Supabase Auth JWT (localStorage session in `src/integrations/supabase/client.ts`) + RLS + `owner/admin/member` roles + `platform_admins` super/support/billing levels. Edge calls use service-role or user JWT (`supabase/functions/_shared/edge-auth.ts`); UI gates in `src/components/auth/{ProtectedRoute,RoleGate,PlatformAdminRoute}.tsx`. MFA/password policy claims exist only in docs, not verified in repo. |
| AI | `supabase/functions/_shared/ai-config.ts`: active provider `LOVABLE` gateway (`google/gemini-3-flash-preview` FAST, `google/gemini-2.5-pro` SMART), direct Anthropic Claude path (`_shared/anthropic-client.ts`), OpenAI keys/models retained; per-use configs (`chat`, `extraction`, `classification`, `analysis`, `prediction`, `chat_unified`), model cost table + usage tracking into `ai_usage_logs`. Embeddings: `text-embedding-3-small` via OpenAI (`embed-knowledge`, `embed-lead-memory`, `search-knowledge-semantic`). Voice: Retell (`retell-*`), ElevenLabs STT/TTS, VAPID web push, Resend email (`send-email`), Meta WhatsApp Cloud API, Twilio number provisioning, Stripe, Zoho CRM. |
| Queues/schedules | `message_queue` + `claim_message_queue_batch` RPC; `pg_cron`+`pg_net` (`supabase/migrations/20251226200624_...sql`) call `process-message-queue` every minute (`20260226170928_...sql`) with WABA-tier pacing and 2s→60s exponential backoff (`supabase/functions/process-message-queue/index.ts`). Other async lanes: `step_executions`, `zoho_writeback_queue`, `notifications` (status `queued`), `flow_executions`, `bulk_send_jobs`, daily stale-lead rescue at 16:00 (`20260420162902_...sql`). |
| Deploy | SPA built by GitHub Actions on push to `main` (Node 22, OIDC AWS role), hashed assets to S3 immutable, `index.html` no-cache, CloudFront invalidation (`.github/workflows/cd-prod.yml`). No backend deploy/IaC in repo — [guess] Supabase/Lovable-side deploy is external. Production host referenced in code: `app.hiaxia.com`, `oaslwgegzqvpyckmkfcy.supabase.co`. |

Channels actually implemented: WhatsApp (primary), web chat (`web-chat*`), voice calls (Retell), in-app/push/email notifications. **No iMessage or Telegram code found.** `sms` exists as a flow-node type and Twilio number capability but no SMS send function was found (`src/hooks/useFlows.ts`, `supabase/functions/twilio-provision/index.ts`).

## 2) Architecture, boundaries, data model

**Boundaries.** Frontend never imports backend code; it talks to PostgREST/Realtime with one typed client and invokes functions by name. Backend functions share logic via `supabase/functions/_shared/**` (policies, tools, prompts, phone/intent/anti-loop helpers) — a "deep module" pattern in intent only: callers pass a small command, but many functions still inline orchestration (e.g. `whatsapp-webhook/index.ts` 1,862 lines, `conversation-orchestrator/index.ts` 2,010). Request flow: inbound webhook → signature check (`_shared/webhook-signatures.ts`) → dedup (`inbound_dedup`) → normalize (`_shared/pipeline/normalize-inbound.ts`) → policy/intent (`policy-engine.ts`, `intent-classifier.ts`, `loop-breaker.ts`) → prompt via `prompt-resolver.ts` → LLM+tools (`agent-chat-v3/index.ts`, `_shared/tools/tool-dispatcher.ts`) → `whatsapp-send*` / queue. Side effects are mostly explicit service-role writes, not hidden behind a domain API — [guess] worth hardening in temari. Outbound events go through `notify-lead-event` → `outgoing_webhooks` (HMAC headers, retries, logs) and `webhook_logs`/`phase_webhook_logs`.

**Core tables** (from `src/integrations/supabase/types.ts`): tenant `accounts`, `workspaces`, `profiles`, `roles`, `user_workspaces`, `user_workspace_roles`, `workspace_invites`, `platform_admins`; CRM `leads`, `lead_qualifications`, `lead_memories`, `lead_notes`, `lead_properties`, `lead_property_matches`, `lead_status_audit`, `lead_event_idempotency`, `developments`, `properties`, `appointments`, `advisor_groups*`; messaging `conversations`, `messages`, `message_queue`, `message_templates`, `quick_replies`, `channel_configurations`, `web_chat_sessions`, `conversation_*` (notes, focus, context cache, orchestration), `voice_calls`, `voice_call_bundles`, `retell_webhook_events`; automation `flows`, `flow_nodes`, `flow_edges`, `flow_executions`, `step_executions`, `bulk_send_jobs`; events/ops `notifications`, `notification_preferences`, `push_subscriptions`, `outgoing_webhooks`, `workspace_webhooks`, `webhook_logs`, `phase_webhook_logs`, `billing_events`, `ai_usage_logs`, `agent_tool_logs`, `eval_*`, `zoho_*`.

Key schema excerpts (trimmed, current shapes from `src/integrations/supabase/types.ts`; originals in cited migrations):

```sql
-- supabase/migrations/20251224171310_...sql + generated Row
CREATE TYPE lead_status AS ENUM ('new','contacted','qualified','proposal','negotiation','won','lost');
-- leads: id, workspace_id, name, first_name, last_name, phone, phone_e164, phone_normalized,
-- status lead_status, axia_status axia_lead_status /*14 states*/, source lead_source,
-- assigned_to, advisor_group_id, email, company, notes, tags[], custom_fields jsonb,
-- budget_min/max, budget_currency, bedrooms_min/max, zones_of_interest[], property_types[],
-- property_interest_id, development_interest_id, external_ref jsonb, crm_url, zoho_id fields,
-- last_contact_at, created_at, updated_at
```

```sql
-- supabase/migrations/20260105170214_c6f77b67-...sql (properties)
id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
name TEXT NOT NULL, slug TEXT NOT NULL,
property_type TEXT NOT NULL, operation_type TEXT DEFAULT 'venta',
address TEXT, colonia TEXT, city TEXT, state TEXT, zip_code TEXT,
latitude DECIMAL(10,8), longitude DECIMAL(11,8), zone TEXT,
bedrooms INTEGER, bathrooms DECIMAL(3,1), parking_spots INTEGER,
construction_m2 DECIMAL(10,2), terrain_m2 DECIMAL(10,2), price NUMERIC NOT NULL,
currency TEXT DEFAULT 'MXN', amenities TEXT[], features TEXT[],
cover_image_url TEXT, gallery_urls TEXT[], virtual_tour_url TEXT, brochure_url TEXT,
tags TEXT[], keywords TEXT[], ai_summary TEXT, status TEXT DEFAULT 'disponible',
is_active BOOLEAN DEFAULT true, assigned_agent_id UUID REFERENCES agents(id),
-- later additions: development_id, off_market, external_id/source, property_code,
-- total_fractions, available_fractions, days_per_fraction, floor, tower, unit_number
```

**owner / location:** there are **no** `owners` or `locations` tables. Closest equivalents: `accounts.owner_id → auth.users` (`20251224164039_...sql`), free-text `developments.developer`, `properties.{address,colonia,city,state,zip_code,zone,latitude,longitude}`, and locale dictionaries in `src/lib/countryConfig.ts` / `_shared/country-terminology.ts` (MX vs ES: recámaras/habitaciones, colonia/barrio, alberca/piscina). temari's normalized owner/location entities would be new work, not a copy.

```sql
-- supabase/migrations/20251224172608_...sql (messaging)
conversations: id, workspace_id, lead_id NULL, contact_name, contact_phone, contact_email,
  channel TEXT DEFAULT 'whatsapp', status conversation_status, unread_count,
  assigned_to, ai_enabled, ai_manual_override, ai_processing_lock, metadata jsonb
messages: id, conversation_id, direction ('inbound'|'outbound'),
  status ('pending'|'sent'|'delivered'|'read'|'failed'), content, content_type,
  media_url, sender_id, external_id, metadata jsonb, created_at, processed_by_agent
-- message_queue (20260106025050_...sql): lead_id, conversation_id, message_content,
--   message_type, priority, scheduled_for, status, attempts/max_attempts, agent_id,
--   started_at/completed_at, error_message, result jsonb
-- notifications: workspace_id, tenant_id, to_user_id, channel whatsapp|email|in_app|push,
--   type (22 enum values), title/body, payload jsonb, status queued|sent|failed,
--   scheduled_at/sent_at/read_at, delivery_attempt, last_error
-- outgoing_webhooks: workspace_id, name, webhook_url/secret/headers, notify_on_events[],
--   notify_on_phases[], notify_on_statuses[], include_recent_messages, retry_count,
--   last_success_at, last_error
-- event log tables: webhook_logs, phase_webhook_logs, retell_webhook_events,
--   lead_event_idempotency, billing_events, ai_usage_logs
```

Funnel mismatch: `leads.status` still uses the old `new/contacted/qualified/proposal/negotiation/won/lost` enum, while `leads.axia_status` carries the operational 14-state machine (priority/terminal/billable) from `supabase/functions/_shared/lead-status.ts` and `_shared/leadStateMachine.ts`. Neither matches temari's proposed `new/contacted/appointment/trash` + `proposal/legal/win/lost` exactly — [guess] tempo should keep two orthogonal axes (funnel stage + conversation state) with one config table.

## 3) Worth reusing for temari

| Asset (path) | Why |
|---|---|
| `supabase/functions/_shared/ai-config.ts`, `anthropic-client.ts` | Provider abstraction + model routing/cost table in one place; copy the idea (not the pinned model IDs/TEMP diagnostics). |
| `_shared/prompt-resolver.ts`, `prompt-builder.ts`, `agent-chat-v3/prompt-v11.ts`, `src/components/admin/{PromptEditor,PersonaEditor,PromptTestPanel}.tsx`, `validate-prompt-change` | DB-versioned prompts, modular assembly, persona/tone variants, admin editing and pre-deploy validation; high-value for an AI-first CRM. |
| `_shared/policy-engine.ts`, `tool-choice-policy.ts`, `loop-breaker.ts`, `policies/output-budget-guard.ts`, `anti-hallucination.ts` | Deterministic rules above the LLM (critical intents, tool gating, grounding) — directly reusable as generic guardrails. |
| `_shared/tools/{tool-dispatcher,tool-executor,schemas,validator}.ts` + `_shared/tools/__tests__/` | Typed tool registry with validation and 30+ regression tests; a good skeleton for "deep module" commands with hidden side effects. |
| `_shared/leadStateMachine.ts`, `_shared/lead-status.ts`, `src/lib/leadStatus.ts` | Status priority/terminal/billable config, no-downgrade rule, rescue grace window. Reuse the *pattern*, consolidate into one source (see §5). |
| `_shared/phone-normalizer.ts` (+ tests), `_shared/webhook-signatures.ts` | E.164 normalization incl. MX `+521` legacy; HMAC verification for Meta/Retell inbound webhooks. |
| `supabase/functions/notify-lead-event/index.ts` + `outgoing_webhooks` + `test-outgoing-webhook` | Standardized outbound event envelope (status/appointment/note changes), per-workhook filters, HMAC, retries and logs — close to temari's "standardized outbound events". |
| `process-message-queue/index.ts` + `claim_message_queue_batch` SQL RPC | DB-backed queue with atomic claim, per-tenant rate limits and bounded backoff; reusable for multi-channel sending. |
| `src/lib/countryConfig.ts`, `_shared/country-terminology.ts`, `_shared/format-address.ts` | MX/ES formatting, currency, terminology and address rules — directly relevant to temari's two markets. |
| `webhook-crm/index.ts`, `_shared/crm-origin.ts`, `src/lib/leadStatus.ts` | Generic lead-ingest payload normalization, dedup by phone, CRM anchor IDs; replace Zoho specifics with per-account ETL adapters. |
| `run-evals`, `seed-eval-conversations`, `eval_conversations/eval_runs/eval_turns/eval_results`, `src/pages/admin/Evals.tsx` | Golden-conversation evaluation harness with model-based scoring — worth keeping for an autonomous assistant. |
| RLS + SECURITY DEFINER helper pattern (`20251224164039_...sql`), generated `types.ts`, `src/hooks/*` + `useMessagesRealtime.ts` | Proven tenant isolation, typed client, filtered realtime subscriptions with debounced invalidation. |

## 4) Drop or simplify

- **Functional scope:** 101 functions and 261 frontend components for an AI-first CRM is too wide. Drop web-chat widget, visual flow builder (`src/components/flows/*`, `flows`/`flow_nodes`/`flow_edges`), knowledge-base RAG/embeddings, Retell+ElevenLabs voice stack, Stripe credits/trial/topups/billing reconciliation, phone-number marketplace, handoff SLA tooling, ROI/campaign dashboards until proven necessary.
- **Business rules:** 14 lead states with priority/terminal/billable flags, 5-minute rescue grace, high-interest rescue, auto-rescue and zombie-flow cleanup (`auto-rescue-*`, `cleanup-zombie-flows`, `revive-zombie-flows`) encode one agency's sales process. Use a small configurable state machine with explicit events; no priority arithmetic, no billable flags in status definitions.
- **Property-specific guardrails** (budget guard, landmark→colonia mapping, phantom-property/citation rules in `prompt-v11.ts`) are valuable patterns but the rules themselves belong in temari config, not in the prompt.
- **Integrations:** Zoho two-way sync/backfill/retry queues (`zoho-*`) → one generic CRM/ETL adapter with idempotent upserts; WABA-tier throttling and Meta 131049/131026 handling → a provider-agnostic rate limiter.
- **Duplication:** two status enums, two prompt systems (DB `platform_prompts` + hardcoded prompt-v11), two country-terminology modules, `message_queue` + `step_executions` + `bulk_send_jobs` + `notifications` queues. temari should have **one** queue primitive and one config source.
- **Docs/tooling weight:** 7.9k-line generated `types.ts`, 400+ migrations, checked-in `.understand-anything/tmp/*.json` scratch — generate types in CI, squash migrations early, keep scratch out of git.

## 5) Recurring problems and traps seen

- **Git gives no churn signal:** only four commits (`176ce02`, `c956e0b`, `072fb78`, `1a67b3a`, all 2026-06-04/05), essentials squashed into `init`. Migration timestamps are the only usable cadence proxy: 43 (Dec), 150 (Jan), 49 (Feb), 24 (Mar), 50 (Apr), 87 (May), 5 (Jun) — sustained hot churn around conversation/AI fixes.
- **Docs drift badly.** `README.md` says 51 functions, docs say "55+", code has 101. Docs reference `agent-chat-v2`, `voice-outbound`, `workspace_members`, `provider_message_id`, WELCOME phase — none exist as named (`agent-chat-v3`, no voice-outbound function, `user_workspaces`, `external_id`, phase names differ). `README.md` points to `.lovable/AXIA-ARCHITECTURE.md` which is absent. Treat both root docs as aspirational.
- **Status inconsistency (real bug risk):** `profiled` is `terminal: true` in `src/lib/leadStatus.ts` but `terminal: false` in `_shared/lead-status.ts`; `human_takeover` and `profiled` both display "Reactivado"; `_shared/leadStateMachine.ts` header says it was created because transition logic was duplicated in four places. Two enums (`status`, `axia_status`) on the same row invite bad writes.
- **Prompt/model churn:** `_shared/ai-config.ts` has `TEMP DIAGNOSTIC` on SMART model, "upgraded from"/"increased from" comments throughout; `prompt-v11.ts` says "Hardcoded for the Day 1 implementation. Will be moved to platform_prompts once stable" while docs claim DB-only prompts. Prompt regressions are common enough to warrant `validate-prompt-change`, `PromptTestPanel` and `e2e-baseline-snapshots.test.ts`.
- **Queue/state leakage:** dedicated repair functions (`find_orphan_conversations`, `reconcile-messages`, `cleanup-zombie-flows`, `revive-zombie-flows`, `auto-rescue-stale-leads`, `inbound_dedup`, `lead_event_idempotency`) show that duplicate delivery, stuck flows and lost messages were recurring, not hypothetical. `cleanup-zombie-flows` uses a 30-day threshold with batches of 20 because large `IN` clauses "fail silently".
- **Hardcoded deployment artifacts in migrations:** `20260420162902_...sql` embeds a Supabase project URL and an anon JWT in a cron job; `20260123155815_...sql` drops `development_units` and `property_media` only ~18 days after creating them (`20260105170214_...sql`) — schema churn and env coupling.
- **Testing gap:** `vitest.config.ts` includes only `src/**/*.{test,spec}.*`; ~62 Deno test files under `supabase/functions/**` are outside that glob and `package.json` has no `test` script; CD runs no tests. Backend correctness rests on manual `deno test` runs [guess: not enforced in CI].
- **TODOs:** few explicit ones — PII redaction and competitor filtering unimplemented (`_shared/pipeline/output-policies.ts:168-169`), email sending TODO in `send-notification/index.ts:486` despite `send-email/index.ts` existing. The real debt is in comments/tests, not TODO markers.
- **Perf fixes as folklore:** `useMessagesRealtime.ts` documents global message subscriptions causing platform-wide refetches; `AuthProvider.tsx` defers profile fetch "to avoid deadlock"; `useTemplates.ts` repeats duplicate-name checks four times. `AXIA-AUDITORIA-TECNICA-2026-05-26.md` only says two earlier "critical model ID" audit findings were retracted — an audit culture exists but the artifact is thin.

## 6) Agent docs and memory conventions

- No `CLAUDE.md` or `AGENTS.md` exists in this repo (the global `/home/agent/CLAUDE.md` is unrelated and video-specific). Root docs are `README.md`, `AXIA-COMPLETE-DOCUMENTATION.md` (v3.0, Feb 2026: stack, tenants, agents, pipeline, integrations, observability, gaps, revision history) and `AXIA-ARCHITECTURE-EVALUATION.md` (Jan 2026: vendor comparisons, ADR-001..004, Glossary Appendix A). Both include glossaries (Phase, Sub-State, Budget Guard, Loop Breaker, OCC, WABA) and ADRs — good vocabulary, poor freshness (see §5).
- `.understand-anything/` is a generated code-knowledge graph: `meta.json` (1,369 analyzed files at commit `c956e0b`), `knowledge-graph.json` (802 nodes, 859 edges, 10 layers, 13-step "tour", per-node summaries/line ranges/tags), plus checked-in `tmp/ua-*.json` scratch. `.understandignore` documents exclusion syntax but is mostly commented out. This is the closest thing to agent memory: file-level summaries with fan-in/fan-out and a guided tour — useful for onboarding, but stale one commit behind and noisy in git.
- Conventions that do work: `// Single Source of Truth` headers in status modules, ADR numbering, "Fase 3/5/6" and "Sprint 0.6" inline markers showing incremental migrations, and test names tied to specific regressions. Convention that fails: prose architecture docs detached from code; for temari, generate docs from migrations/tools and keep a short, versioned glossary + ADR set in `docs/` instead.
