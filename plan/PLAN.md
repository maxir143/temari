# PLAN

Source of truth for current work. Update it when a milestone or decision changes.

## Now

M0 skeleton done 2026-12-03 (merged to `main`, history in git). **Next: M1 Leads in.** M1 merged. M2 Talk merged 2026-12-03 except ITER-19 (portal parsers, blocked on samples). Open: live Meta/Twilio/Gmail/Outlook tests (need provider apps and approvals), follow-ups below. M3 Assistant merged 2026-12-03 (ITER-21–31; branch review fixed). Open: confirm the OpenAI model id behind "luna" before any live call (`ASSISTANT_MODEL`), live evals (`EVAL_LIVE=1`), M3 follow-ups below. M4 Surface merged 2026-12-04 (ITER-32–44; branch review fixed). User confirmed M4-a, M4-c, M4-d and changed M4-b (2026-12-04, see M4-b2). M4 follow-ups merged 2026-12-04 (ITER-45–48); no browser screenshots were possible (no Chrome on this host), so the panel needs a manual click-through. M5 on hold (user 2026-12-04). P1 Polish core merged 2026-12-04 (ITER-49–59: cleanup, Bun.WebView e2e with 9 flows + axe on every state, a11y fixes). Private proof harness added 2026-12-05 (`pnpm proof up|run`, `scripts/PROOF.md`): dev ports + local Twilio/webhook fakes, account BYOK key, CSV matrix, takeover/resume, appointments and failure webhooks. Generic account secrets + model slots landed 2026-12-05 (`6f5c589`): `secret.*` and `model_slot.*` replace `assistant_key.*`; Gmail/Outlook stay the BYO lead-email path and Resend stays internal. Property inventory shape approved 2026-12-06: a deep module with one narrow command/query surface, external-ref dedupe per account and source, user merge with last write wins, separate operation and spec rows, coordinates-first location. First core slice landed with this plan entry. Audit fixes 1-7 landed next: atomic outbox claim, property ref/id mismatch guard, group-only spec inheritance, no merge of parent properties, EasyBroker connection source, tenant-scoped credential helper and backfilled property scopes on active owner/admin keys. Audit refactor 8 followed: core now exposes 37 capability functions instead of 82 shallow exports; tables, scoped transactions and raw crypto helpers are test-only, and Twilio status lookup moved into core. Audit refactor 9 followed: Twilio, Gmail and Outlook now share one outbound pipeline; providers only own connection lookup, adapter calls and error translation. Audit refactor 10 followed: Gmail, Outlook and Meta connect routes now share one OAuth start/callback helper; provider modules only build URLs, exchange tokens and link connections. Audit refactor 11 followed: webhook event choices now come from an `event.list` query derived from the contract catalog, with Spanish labels on public event definitions; the hand-copied panel list is gone. Audit refactor 12 followed: event source parsing and country locale live in contracts; query cursors use one base64url JSON helper. Audit refactor 13 followed: inbound payload dedupe hashes canonical JSON, so key order cannot create a second record. Audit refactor 14 followed: replay reuses a queued or processing received event and emits a fresh one only after failure, with the inbound row locked against concurrent replays. Audit refactor 15 followed: core builds one configured handler map from secrets key, signup allowlist and webhook private-URL flag; API and worker pass that map into commands. Audit refactor 16 followed: CSV imports insert inbound rows and emit outbox events in bounded chunks instead of one statement per row. Three-agent audit verified and fixed the real findings that fit current scope: opt-out dispatch guard, bounded API bodies, fenced outbox writes, HMAC OTP hashes, internal payload scrubbing, small property replay/no-op guards, webhook response cancellation, assistant dedupe/budget/usage logging, bounded handler config, starter indexes and safe env defaults. Deferred findings need product/schema decisions (spend cap, public idempotency, mailbox uniqueness, RLS exemptions). EasyBroker connector and panel are next. Phase 2 metric: inventory coverage (active accounts with >=1 canonical property) and lead-to-property match rate. User picks M5 Pilot, more polish or real provider sandboxes after that.

## Assumptions (stated, not confirmed)

- "owners accoints" in the brief means two entities. **Owner** is the property owner. **Account** is the tenant brokerage.
- The brief's "events" entity (notifications, calls, appointments) is called **Activity**, so that "event" keeps its outbound-contract meaning.
- A lead is a person, deduplicated per account. Interest in several properties is lead↔property links, not several leads.
- Trash is a lead stage with a reason and can be reopened.
- A deal opens from a lead after the appointment stage.

## Decisions (2026-12-03)

| # | Decision | Choice | Why |
| --- | --- | --- | --- |
| 1 | Backend stack | Node 24 + Hono + zod + Drizzle + Postgres | User chose it. OpenAPI comes from zod, and it runs on any runtime. |
| 2 | Panel / landing | Vite React SPA; Astro landing | Default, unconfirmed. Headless means the panel is just an API client. |
| 3 | Hosting | Docker images only, cloud-agnostic. Everything is development until prod. Local compose serves as staging. Region is decided at prod time. | User chose it. It keeps any cloud an option. |
| 4 | WhatsApp | Twilio as BSP behind the channel adapter | User chose a BSP. Twilio was my pick because it also covers SMS (one vendor). 360dialog can replace it through the adapter. |
| 5 | LLM | Vercel AI SDK (`ai`); account-scoped secrets and model slots (`chat`, `images`, `audio`, `transcripts`); OpenAI wired first; token/latency log | User chose it 2026-12-03 and changed it 2026-12-05: no hosted key, model id per slot, no env fallback in the worker. |
| 6 | Monorepo tooling | pnpm workspaces, no Turborepo | Default, unconfirmed. |
| 7 | Email sender | Resend for platform OTP/internal mail, console log in dev; Gmail/Outlook OAuth remain each account's BYO path for lead email | User clarified 2026-12-05. No account SMTP credential is stored. |
| 8 | Inventory shape | Deep module: `property.upsert/merge/get/list`; one `properties` table with nullable `parent_id`, external-ref dedupe on `(account, source, external_id)`, one row per sale/rental operation, scoped spec rows, coordinates first | User chose 2026-12-06. Hidden rules stay inside inventory so other modules only pass neutral patches and use property ids. |

Consequences of #3: no cloud-specific services. Object storage uses the S3 API; the local service is chosen when a milestone first stores files (MinIO community images were discontinued, so not MinIO by default). Email goes through an adapter (SMTP/Resend). Postgres is the only stateful dependency.

## Phase 0 milestones (wedge: lead assistant)

- [x] **M0 Skeleton** — monorepo (`apps/api`, `apps/worker`, `apps/panel`, `apps/landing`, `packages/core`, `packages/contracts`), Postgres + migrations, command pipeline with outbox, worker drainer, CI (typecheck + unit tests + doc line-cap check). Fill in the commands section of `CLAUDE.md`.
- [x] **M1 Leads in** — identity (account, user, membership, API key), the `lead.ingest` command with dedup, inbound records plus default mappings for Meta Lead Ads webhook, Google Ads lead form webhook, CSV and API.
- [x] **M2 Talk** (except ITER-19 portal parsers) — conversations module; WhatsApp adapter (Twilio) (send, receive, templates, 24h window); email adapter (send plus inbound parse); opt-out; per-lead lock.
- [x] **M3 Assistant** — first contact, qualify, book appointment (activity), handoff. Policy layer, model call log, golden-conversation evals in CI.
- [x] **M4 Surface** — panel (lead inbox, conversation view, takeover, sources and channels settings); landing with waitlist and signup; outbound webhooks with the standard envelope.
- [ ] **M5 Pilot** — 3–5 brokers across MX and ES. Measure time to first contact, contact rate and appointments per 100 leads.

## M0 notes (kept for M1)

- Toolchain: Node 24.22, pnpm 12.25.1 via corepack, Docker 29 + Compose v5. Commands are in `CLAUDE.md`.
- Test kit: vitest per package (PGlite, run one package at a time), `tsc --noEmit`, and `scripts/smoke.sh` on real Postgres (the only proof of driver behavior).
- Libs are consumed as TS source. Apps are bundled with esbuild only for Docker. The worker is a thin loop; claim/done/fail live in `core`.
- Open shortcuts: `rg "shortcut:"`. Key ones: a single `ADMIN_TOKEN` on `/v1/*`; `authorize()` allows everything.

## M1 plan: Leads in

Goal: a lead from any source becomes one `lead` (found by any of its phones or emails) plus a `temari.lead.ingested.v1` or `temari.lead.reinquired.v1` event, with nothing lost on a mapping failure. Metric hook: the ingestion timestamp is the start of "time to first contact" (M3).

### Decisions (confirmed by the user 2026-12-03)

- **M1-a Auth = email OTP that returns an API key.** No sessions, no passwords.
  - `auth.otp_request {email}` always answers 200 (no account enumeration). The code is 6 digits, stored as an HMAC hash, valid 10 min, max 5 attempts, max 3 requests per email per 10 min.
  - `auth.otp_verify {email, code, account?}` on success, in one transaction: if the email has no user → create user → owner account (from `account: {name, country, timezone}`, required for new users, else `account_required`) → owner membership → API key. Existing user → a new API key for their owner account (`account_id` picks one when they own several).
  - Returns `{api_key, account_id, user_id, created}`. The key is shown once, stored as a hash with a visible prefix `tmr_`, and tied to one account.
  - The code is emailed through the outbox (internal event `temari.auth.otp_requested.v1`, never webhook-subscribable) and an SMTP sender in the worker. Local mail goes to Mailpit in compose; the smoke test reads the code from the Mailpit API.
  - `ADMIN_TOKEN` and the public `account.create` route are removed. Accounts are created by `auth.otp_verify` only.
- **M1-b Dedup = any contact match.** A lead has many contacts (`lead_contacts`: kind `phone|email`, normalized value, free `label` such as `primary`, `office`, `work`, one `is_primary` per kind). Unique per account on (kind, value).
  - No phone or email of the inquiry matches → new lead with those contacts (first of each kind is primary).
  - Any match → append a `lead_inquiries` row to the matched lead and emit `reinquired`. Lead fields and contacts are not changed in M1 (fill or replace from the payload comes later). If phone and email match different leads, the phone match wins and the inquiry records the conflict.
- **M1-c** `libphonenumber-js` (min metadata); default country from the account.
- **M1-d** Default mappers as code, one per source adapter. JSONata only when a user asks.
- **M1-e/f Connections are per account; Temari is the infrastructure.** Temari owns one Meta app and one Google app; each account connects its own Meta pages / Google Ads forms as a `connection`.
  - Google Ads lead form webhooks are configured per form: `POST /v1/inbound/google_ads/<connection_id>`, `google_key` = the connection secret.
  - Meta webhooks are per app, not per account: one `POST /v1/inbound/meta_lead_ads` (signature `X-Hub-Signature-256` with the app secret), routed to a connection by `page_id`. Accounts connect pages with Meta OAuth (start → callback → page tokens stored encrypted → page subscribed to `leadgen`).
  - The user has a Meta app and a Google Ads app. Credentials go in `.env` only (`META_APP_ID`, `META_APP_SECRET`, `META_VERIFY_TOKEN`, `SECRETS_KEY`, `PUBLIC_URL`). Live tests need a public HTTPS tunnel; other pages need Meta App Review (`leads_retrieval`, business verification).
  - Google Ads API (OAuth app) is not needed for webhook leads; it waits for pulls or offline conversions.
- **M1-g** Portal lead emails move to M2. Collect samples now.
- Assumption: the idempotency key is the `Idempotency-Key` HTTP header, carried in `CommandContext`, not a field in every input.

### Backlog (one ITER each; waves in parentheses; schema ITERs run serially because migrations conflict)

- [x] ITER-1 (w1) `contracts`: `auth.otp_request`, `auth.otp_verify`, `apikey.issue`, `apikey.revoke`, `lead.ingest` (name, contacts[], source, source_ref, consent, attributes); events `lead.ingested`, `lead.reinquired`, internal `auth.otp_requested`; an `internal` flag in the event catalog.
- [x] ITER-2 (w2) `core` schema: `users`, `memberships`, `api_keys`, `otp_codes`, `idempotency_keys`; `outbox.account_id` nullable for system events; `withAccount` helper + RLS fail-closed; pipeline idempotency (same key → same result).
- [x] ITER-3 (w2) `worker` email: SMTP sender (`nodemailer`) for `auth.otp_requested`; Mailpit service in compose; `.env.example` SMTP vars.
- [x] ITER-4 (w3) `core` identity handlers: otp request/verify, apikey issue/revoke, API key lookup, real `authorize()` (account match; key rights = scopes ∩ creator role).
- [x] ITER-5 (w4) `api` auth: public `/v1/auth/otp/request` and `/verify`, `Bearer tmr_…` middleware, `Idempotency-Key` header, rate limit on OTP routes, remove `ADMIN_TOKEN` and `account.create` from the command catalog (its handler stays for reuse).
- [x] ITER-6 (w4) `core` leads: `leads`, `lead_contacts`, `lead_inquiries`, normalization, dedup per M1-b, `lead.ingest` handler.
- [x] ITER-7 (w5) `core` ingestion: `connections` (source, secret hash, encrypted credentials, external ref such as `page_id`, status), `inbound_records` (raw verbatim, payload hash unique per connection, `received|mapped|blocked`, reason, lead_id), `inbound.accept`, `inbound.replay`, outbox job that maps records.
- [x] ITER-8 (w6) adapter `google_ads`: webhook route, `google_key` check, default mapper, fixtures.
- [x] ITER-9 (w7) adapter `meta_lead_ads`: GET verify challenge, signature check, `page_id` routing, Graph lead fetch behind an interface (fixtures in tests), default mapper.
- [x] ITER-10 (w7) CSV: `lead.import_csv` (header mapping in the request; each row goes through `inbound.accept` with source `csv`).
- [x] ITER-10b (w8) CSV follow-ups from verify: drop `csv` from `connection.create` sources (one csv connection per account); reject duplicate headers; abort parsing at row 5,001.
- [x] ITER-11 (w8) Meta connect: OAuth start/callback, long-lived page tokens encrypted with `SECRETS_KEY`, page subscription as an outbox job.
- [x] ITER-12 (w9) Extend `scripts/smoke.sh`: OTP signup via Mailpit, ingest the same lead twice (one lead plus a `reinquired` event), a bad payload (`blocked`, then replay), RLS fail-closed on real Postgres. Write `docs/domains/{identity,leads,ingestion}.md`.

### M1 follow-ups

- [x] Meta OAuth state single use; callback re-checks the starting API key (ITER-13).
- [x] Internal event payloads (OTP code) nulled once delivered (ITER-13).
- [ ] Smoke binds fixed host ports (3000/5432/8025/8026/8080/8081): parameterize with a compose overlay + project name if a dev stack must run beside it.
- [ ] Email connections are unique per mailbox across all accounts: two brokers cannot connect the same shared inbox (make the index per account if that comes up).
- [ ] Mailbox cursor reset skips the gap (Gmail history expiry, Graph 410): backfill with a date-filtered list.
- [ ] Rate limiter is per process and uses the socket address; move to Postgres or the proxy before >1 API replica or behind a proxy.

### M1 traps to watch

- Providers retry webhooks: dedup on the payload hash and the provider ID before mapping.
- Answer webhook receivers in under 2 seconds. Store raw and return 200; the worker maps (Meta needs a Graph call).
- RLS with one DB role: the policy must fail closed when `app.account_id` is unset. Prove it on real Postgres in the smoke test.
- Never log raw lead payloads, OTP codes or API keys. Raw payloads live in `inbound_records` only.
- OTP: constant-time compare, consume on success only, no enumeration through status codes or timing.

## M2 plan: Talk

Goal: the account talks to a lead on WhatsApp, SMS and email through one conversations module, opt-out is honored, and one reply is in flight per lead. Metric hook: contact rate and time to first contact (M3 uses this path).

### Decisions (confirmed by the user 2026-12-03)

- **M2-a Channels:** WhatsApp + SMS + email. Telegram and iMessage later.
- **M2-b WhatsApp/SMS:** Temari's Twilio account with one subaccount per Temari account (broker's own number and Meta business, Twilio Tech Provider onboarding). Credentials stored encrypted on a `twilio` connection.
- **M2-c Email = connect the broker's own inbox** (Gmail API and Microsoft Graph, OAuth per account). Read by polling with a cursor and overlap (heuristic), send from the broker's own address. Portal lead emails are read from that inbox.
  - Gmail read/send scopes are restricted: production needs Google verification + an annual CASA security assessment. Microsoft needs publisher verification. Build against fixtures; live tests with test users until approved.
- **M2-d Opt-out = intent, not action.** A keyword (`BAJA`, `ALTO`, `STOP`, `CANCELAR`, `UNSUBSCRIBE`, case/accents folded) or an email unsubscribe only flags `opt_out_requested`. The AI agent (M3) or a human executes `lead.opt_out`.
  - Assumption (lowest risk, confirm later): while an intent is open, automatic (assistant) sends to that lead are blocked; humans can still send to confirm or resolve.
- **M2-e Templates:** a fixed set per locale (`es-MX`, `es-ES`) via Twilio Content API, used only outside the 24h window.
- **M2-f Per-lead lock:** Postgres row lock on the lead row (`FOR UPDATE SKIP LOCKED`, `withLeadLock`) in the reply job, so all channels of one lead share it; no Redis.
- **M2-g Portal parsers:** Idealista, Fotocasa, Inmuebles24, Lamudi; blocked until real samples exist.

### Backlog

- [x] ITER-14 conversations core: `conversations` (lead, channel, address, `last_inbound_at` for the 24h window), `messages` (direction, body, status, provider id unique per channel), commands `message.send`, `message.receive` (internal), `lead.opt_out`, `lead.opt_out_resolve`; events; opt-out intent detector (pure function); per-lead lock helper.
- [x] ITER-15 `twilio` connection: subaccount credentials (encrypted), sender numbers, connect command.
- [x] ITER-16 Twilio adapter (WhatsApp + SMS): `X-Twilio-Signature` check, inbound webhook, status callbacks, send in the worker, templates.
- [x] ITER-17 Gmail adapter: OAuth connect, history polling (cursor + overlap), send.
- [x] ITER-18 Microsoft Graph adapter: OAuth connect, delta polling, send.
- Known limit (M2): a crash between Microsoft's token response and `connection.link_email` loses the rotated refresh token; the mailbox ends `disabled` and the user reconnects.
- [ ] ITER-19 (blocked: needs real samples) portal email parsers (after samples) into `inbound.accept` with source `portal_email`.
- [x] ITER-20 smoke (fake Twilio and mail providers: send, inbound reply, opt-out intent blocks the assistant path) + `docs/domains/conversations.md`.

### Long-lead for M2
- Twilio account + Tech Provider onboarding; first WhatsApp sender; template approval.
- Google OAuth app verification + CASA assessment (Gmail restricted scopes); Microsoft publisher verification.
- Portal email samples.

## M3 plan: Assistant

Goal: every new lead gets a first message within minutes, is qualified by the assistant and either books an appointment or is handed to a human. Metric hooks: time to first contact, contact rate, appointments per 100 leads.

### Decisions (confirmed by the user 2026-12-03)

- **M3-a Autonomy:** the assistant auto-sends. A human can take over at any time (`lead.handoff`); only a human resumes (`lead.assistant_resume`).
- **M3-b Model (changed again by user 2026-12-05):** Vercel AI SDK with account-scoped secrets and model slots. **No hosted key exists:** each account stores a provider key with `secret.set` and binds a slot with `model_slot.set`; only OpenAI is wired first, and `chat` is the only consumed slot. Tests and CI use `MockLanguageModelV4` from `ai/test` and make no network calls.
  - The worker resolves `modelFor(accountId, slot)` per run and skips assistant jobs when the chat slot is missing; `ASSISTANT_MODEL` survives only in eval config.
  - Smoke and proof call the real `OPENAI_BASE_URL` only with a caller-supplied test key and model id (`ASSISTANT_BYOK_KEY` / `PROOF_BYOK_API_KEY`), stored through `secret.set` + `model_slot.set`.
- **M3-c Booking:** a Temari `appointment` activity plus weekly agent availability (per user, weekday, local start/end, IANA timezone). No calendar sync in M3.
- **M3-d Knowledge:** qualify only: budget, zone, timing, property type. No property facts. A property question gets "an agent will confirm" and stays in the flow.
- Assumption: the agent executes `lead.opt_out` only when the lead's message clearly confirms the opt-out; anything unclear becomes a handoff.
- Decision (mine, 2026-12-03): the assistant run takes a fenced per-lead lease (like the mailbox lease), not `withLeadLock`. A row lock held through a model call would block the run's own commands (each runs its own transaction and updates the lead). A failed claim throws, so the outbox retries later. ITER-27 updates the conversations doc rule and removes `withLeadLock` if nothing else uses it.
- Assumption: model output never writes directly. Every assistant action is a core command with actor `{type:'assistant'}` and passes `canSend` (D1).

### Backlog

- [x] ITER-21 activities + availability: tables `activities` (kind `call|appointment|notification`, lead, user, starts_at, ends_at, status) and `agent_availability`; commands `availability.set`, `appointment.book` (inside an availability slot, no overlap per agent), `appointment.cancel`; events. Booking moves the lead stage to `appointment`.
- [x] ITER-22 assistant state + log: commands `lead.qualify` (writes `attributes.qualification`), `lead.handoff`, `lead.assistant_resume` (human only); table `model_calls` (account, lead, purpose, model, prompt_version, input/output tokens, latency_ms, outcome; no prompt or reply text).
- [x] ITER-23 core for the run: per-lead assistant lease (`leads.assistant_run_id`, `assistant_run_until`; internal `lead.assistant_claim` / `lead.assistant_release`, fenced by run id), read helpers `loadAssistantContext` (lead, qualification, conversations, last 20 messages) and `findOpenSlots` (availability minus scheduled appointments).
- Known limit (M3): on a DST fall-back night, `findOpenSlots` resolves an ambiguous wall-clock end to the later instant, so that one slot spans two real hours and may be hidden by a nearby booking. Conservative (never double-books); fix if brokers book across 01:00–03:00 on that night.
- [x] ITER-24 assistant runtime in the worker: deps `ai` + `@ai-sdk/openai`; versioned prompts (`assistant/prompts.ts`, version string per prompt); `generateText` with tools mapping 1:1 to commands (`send_reply`, `qualify`, `find_slots`, `book_appointment`, `handoff`, `opt_out`); stop on `send_reply` or `handoff`, step cap 6; one `model_call.record` per run. Tests with `MockLanguageModelV4`.
- [x] ITER-25 triggers: `temari.lead.ingested.v1` (first contact: WhatsApp uses the `welcome` template with no model call; email/SMS uses the model) and `temari.message.received.v1` (reply) subscribers; claim the lease or throw so the outbox retries; config read once in `main.ts`; `.env.example`.
- [x] ITER-26 golden-conversation evals: scripted lead turns + mock model, assert the command trail (never sends to opted out or handed-off leads, property question gets no facts, booking lands in a free slot). Runs in `pnpm test`. A live variant runs only with `EVAL_LIVE=1`.
- [x] ITER-27 smoke (assistant path; the fake OpenAI server was later removed in favour of the real `OPENAI_BASE_URL` endpoint) + `docs/domains/assistant.md` and `docs/domains/activities.md`.
- [x] ITER-28 runtime hardening (+ ITER-28b lead_data escape) (branch review): tool errors no longer swallowed, 60s model timeout + outbox-owned retries, reply dedupe by `reply_to_message_id` under the lease, opt-out intent gets only opt_out/handoff tools, non-retryable model errors hand off, 8 replies/24h budget, lead data out of the system prompt, failed outbound out of history, 2h min notice.
- [x] ITER-29 core review fixes (+ ITER-29b handoff lock): one future appointment per lead, 60 min min notice, assistant booking only while active, lead row lock in message.send, activities index, model_call.record cleanup.
- [x] ITER-30 smoke assertions (count after the action, positive first-contact condition, scoped drain check) + docs match code (assistant.md, activities.md, conversations.md wording).

- [x] ITER-31 smoke regression: a raw SQL meta read only worked on PGlite; meta now comes from `loadAssistantContext`.

### M3 follow-ups
- The drain runs events one by one in batches of 10; a slow model call delays the batch and the 5-minute reclaim can redeliver rows still waiting. Safe via lease + dedupe; move assistant events to their own queue or smaller batches at pilot load.
- Events handled while `ASSISTANT_MODEL` is unset are marked done and never backfilled when the key is added.
- The lease (180s) bounds the model call (60s deadline per run) but not DB work inside tools or after the model; a hung statement past the lease could let a second run reply. Add a Postgres `statement_timeout` for the worker role if it shows up.
- Auto-reply mail (`Auto-Submitted` header) is not detected; the 8-replies-per-24h budget bounds the loop.

## M4 plan: Surface

Goal: a broker signs up from the landing, connects sources and channels, watches leads arrive in the panel inbox, reads every conversation, takes over or resumes the assistant, and integrations receive signed webhooks. Metric hook: activation (signup to first connected source) for M5, and contact rate / appointments per 100 leads become visible per account.

### Decisions (defaults 2026-12-04, user did not answer in 5 min; override any time)

- **M4-a Panel auth = httpOnly session cookie.** `auth.otp_verify {session: true}` issues a normal API key with `expires_at` = now + 12h, name `panel session`; the API sets it as cookie `tmr_session` (HttpOnly, SameSite=Strict, Path=/, Secure when `PUBLIC_URL` is https) and omits `api_key` from the body. Cookie auth is accepted only when `Origin` is in `CORS_ORIGINS` (CSRF guard). Bearer keys stay for integrations. `auth.logout` revokes the current key. Changes M1-a ("no sessions") for the panel only.
- **M4-b Signup = waitlist + manual approve.** Landing posts `waitlist.join` (public, always 200). An operator approves with `pnpm --filter @temari/core waitlist:approve <email>` (system command `waitlist.approve`). `auth.otp_verify` creates a new user only for an approved email (`signup_not_approved`); existing users are unaffected.
- **M4-b2 (user, 2026-12-04) replaces M4-b's approval step:** the signup gate is env `SIGNUP_ALLOWLIST` (comma-separated emails, trimmed, case-insensitive). Empty or unset = open signup. The waitlist only collects interest; `waitlist.approve` and its script are removed. Read at call time so tests and deploys change it without code. Assumption: entries are full email addresses, not domains.
- **M4-c UI language = Spanish only** (neutral, MX + ES). No i18n layer.
- **M4-d Panel stack = Tailwind v4 + shadcn/ui** (copy-in Radix components), `react-router`, `@tanstack/react-query` (polling every 10s, no SSE). The panel imports `@temari/contracts` for types; it talks to the public API only (architecture).
- Decision (mine): **read API = query catalog** mirroring commands: zod contracts in `contracts/src/queries`, handlers in `core/src/queries` (read-only, account-scoped, scope `leads:read` unless stated), route `POST /v1/queries/<name>` generated with OpenAPI. Cursor pagination, never offset.
- Decision (mine): **outbound webhooks = Standard Webhooks.** Headers `webhook-id` (event id), `webhook-timestamp`, `webhook-signature: v1,<base64 HMAC-SHA256 of id.timestamp.body>`; secret `whsec_` + base64(32 bytes), shown once, stored encrypted. Body = the event envelope. Fan-out: one internal `temari.webhook.delivery_requested.v1` per matching active subscription, so one failing endpoint never re-sends to the others. Non-2xx or timeout (10s) throws, the outbox retries (~13h cap). Internal events are never subscribable.
- Decision (mine): **SSRF guard** on webhook URLs at save time (https only, no IP literals in private/loopback/link-local ranges) and at fetch time (resolve DNS, reject private addresses, no redirects). `WEBHOOK_ALLOW_PRIVATE=1` only for tests/smoke.
- Assumption: lead list order = `leads.updated_at desc, id desc`; `message.send` and `message.receive` bump `leads.updated_at` so active conversations rise to the top.
- Assumption: Google Ads connection setup shows the webhook URL + key in settings; Meta/Gmail/Outlook use the existing `/v1/connect/*/start` routes; Twilio uses `connection.connect_twilio`.

### Backlog (waves: schema and catalog ITERs run serially)

- [x] ITER-32 query pipeline + lead queries: `queries` catalog, `executeQuery`, generated `POST /v1/queries/<name>`; `account.me`, `lead.list`, `lead.get`, `lead.messages`; bump `leads.updated_at` on send/receive. (W1)
- [x] ITER-41 landing (Astro, Spanish): hero, how it works, waitlist form posting `waitlist.join`, link to panel signup. No UI deps. (W1)
- [x] ITER-33 settings queries: `connection.list` (never credentials), `availability.list`. (W2)
- [x] ITER-32b keyset cursor keeps microsecond precision (lead.list, lead.messages). (W2)
- [x] ITER-34 panel session: `api_keys.expires_at`, `session` flag on `auth.otp_verify`, cookie, `auth.logout`, `CORS_ORIGINS`, shared request-key helper (Bearer or cookie+Origin) replacing `bearerKey` callers. (W3)
- [x] ITER-35 waitlist: `waitlist_entries`, `waitlist.join` (public), `waitlist.approve` (system) + script, signup gate in `auth.otp_verify`; tests/smoke approve first. (W4)
- [x] ITER-36 webhook subscriptions: table (RLS), `webhook.create` (secret once), `webhook.delete`, `webhook.list` query, scope `webhooks:write`, SSRF save-time check. (W5)
- [x] ITER-37 webhook delivery (worker): fan-out command + internal event, signed delivery with SSRF fetch-time check, `apps/worker` README contract doc. (W6)
- [x] ITER-38 panel foundation: deps, typed client from contracts, login/signup (OTP + session), shell + nav, logout. (W6)
- [x] ITER-39 panel inbox + conversation view: list (filters, search, polling), lead detail, timeline, composer, takeover/resume, opt-out resolve, appointment cancel. (W7)
- [x] ITER-39b expose `opt_out_requested` on lead.get and `connection_id` on lead.messages conversations; panel drops its two workarounds. (W7)
- [x] ITER-39c inbox fixes: `send_blocked` 422 with reason, scroll on open, infinite list without gaps, first contact from the composer. (W8)
- [x] ITER-40 panel settings: sources & channels, availability editor, webhooks. (W8)
- [x] ITER-40b user disconnect: `connection.disable` is internal so the panel gets 404; expose a scoped path (`connections:write`). (W9)
- [x] ITER-43 fix batch: `triggers.test.ts:538` vs webhook fan-out subscriber; per-route 422 description for `auth.otp_verify`; delete unwired `review-39c.test.mjs`; restore atomic `update ... where status=active returning` in `connection-disable.ts`; + webhooks-verify findings. (W9)
- [x] ITER-42 smoke + docs: waitlist → signup with cookie → queries → signed webhook to a fake receiver; panel/landing build in compose; `docs/domains/webhooks.md`, identity/glossary/architecture updates. (W9)
- Loop rule (2026-12-04): 4 CPUs. At most 2 pis running PGlite suites at once; verifies run touched test files with `--maxWorkers=1 --hookTimeout 60000`; full suites once before merge. ITER-36 verify re-queued (killed under load).
- [x] ITER-44 branch-review fixes: bounded webhook DNS/fetch, `webhook.list` owner/admin only, undici pinned-address dispatcher, more blocked ranges, drain bodies, CORS split, session keys without `apikeys:write`, `SECRETS_KEY` at boot, per-route rate buckets. (W10)
- M4 follow-ups (user chose to fix them first, 2026-12-04):
  - [x] ITER-45 signup gate = `SIGNUP_ALLOWLIST` env; remove `waitlist.approve` + script; tests/smoke/docs. (F1)
  - [x] ITER-47 trigram indexes for `lead.list q` (pg_trgm; PGlite extension in tests). (F1)
  - [x] ITER-48 panel code-split (lazy routes, vendor chunk) under 500 kB per chunk. (F1)
  - [x] ITER-46 purge the user's expired `panel session` keys on each new session; one migration nulls pre-M4 secret results in `idempotency_keys`. (F2)
- Original list: expired `panel session` keys never purged; `lead.list q` has no trigram index (seq scan per account); pre-M4 `idempotency_keys` rows may hold plaintext secrets (pre-release, no scrub); panel bundle >500 kB (code-split later).
- Not done: UI screenshot (no Chrome/Chromium on this host); manual click-through pending.

## P1 plan: Polish core (before M5; M5 on hold, user 2026-12-04)

Goal: clean repo, then an agent-runnable e2e suite on Bun.WebView that also drives accessibility fixes. Metric: every panel flow is proven by a mechanical run, not a manual click-through.

### Recon (2026-12-04)

- Bun 1.4.5 is installed. Bun.WebView on Linux needs Chrome/Chromium: none on this host, no sudo. Bun also finds Playwright's `chrome-headless-shell` in `~/.cache/ms-playwright`. GitHub ubuntu runners ship Chrome.
- 11 loop-named test files: `core/pipeline-iter43`, `core/webhooks/{iter43-review,review}`, `core/ingestion/csv-parse.review`, `core/commands/m4b2-{allowlist,removal}-review`, `api/{app-iter43,m4b2-allowlist-http}`, `worker/{webhooks-review,webhooks-iter43,csv-review}`. `m4b2-removal-review` asserts on a source comment, not behavior.
- Dead columns `waitlist_entries.status/approved_at` (shortcut in `schema.ts:35`).
- Drift: CLAUDE.md calls panel/landing "stubs"; `contracts/commands/connection.ts:17` cites ITER-11; `.env.example` lacks `PUBLIC_API_URL`, `PUBLIC_PANEL_URL`, `PORT`, `POLL_MS` (check which matter for deploy).
- pnpm "awaiting approval: ai skills" on every install: deny in `allowBuilds`.
- Not yet run: knip (no lint/knip in repo).

### Decisions (defaults, user may override)

- P1-a: e2e lives in `apps/panel/e2e/`, `bun test` + `Bun.WebView`, runs against the compose stack (real Postgres, dev console mailer for OTP codes). No Playwright/Puppeteer dependency.
- P1-b: selectors use accessible role + name only (no CSS classes/test ids). A flow that cannot find its control is an a11y bug, fixed in the panel.
- P1-c: screenshots and failure dumps go to `apps/panel/e2e/artifacts/`, git-ignored.
- P1-d: automated a11y check per page with `axe-core` (panel dev dep, injected via `evaluate`). Confirmed by user 2026-12-04.
- P1-e: Chrome = `chrome-headless-shell` in `~/.cache/ms-playwright` (user-level, not a project dep); CI uses the runner Chrome. Confirmed by user 2026-12-04. Host note: no sudo, so the missing system libs were extracted from `apt-get download` debs into `~/.local/chrome-deps/root`; wrapper `~/.local/chrome-deps/chrome` sets `LD_LIBRARY_PATH` and adds `--no-sandbox` (AppArmor blocks the sandbox). Use `BUN_CHROME_PATH=~/.local/chrome-deps/chrome`.

### Backlog

- [x] ITER-49 (a/b/c per package) fold loop-named tests into their domain test files; drop source-text asserts and duplicates. Done 0d02afb, d5b1420, a57f8ed; 49a2 b5b06ab restored 3 lost cases (existing member vs allowlist, stored agent key with webhooks:write, all internal event types).
- [x] ITER-50 drop `waitlist_entries.status/approved_at` (schema + generated migration), remove the shortcut. Done b2fd56c (migration 0027).
- [x] ITER-51 drift: CLAUDE.md layout, ITER refs in source, `.env.example`, `allowBuilds` deny `ai`/`skills`. Done 94774b3 + 51b 19be287 (real cause: package `ai` waits on pnpm 12 `skills` permission; fix is `permissions.ai.skills: false`).
- [x] ITER-52 knip once (`pnpm dlx`), delete true positives. Done af52f50; 52b drops the dead `account.create` contract.
- [x] ITER-53 e2e harness: helpers (stack up, Mailpit OTP login, role/name queries, screenshot on fail), `pnpm e2e`, `.gitignore`, README for agents.
- [x] ITER-54 flows: login/logout, inbox list+search, lead thread + send, settings sources, webhooks create/delete, availability. Done bc764dd, a162a5f (reverted 4 test-only aria-labels; README rule: a11y fixes must help screen-reader users), f7cdf56, 31e15ce (no order dependence). 9 flows pass.
- [x] ITER-55 a11y: per-page axe check + fixes the flows expose. Done 53ec476: axe on every state, 0 violations; fixed: login main/h1, disabled-button contrast 2.42:1, nav labels, header landmark, duplicate sibling React key in LeadDetail (Timeline+Composer both `key={leadId}`), specific invalid-URL webhook error.
- [x] ITER-56 CI e2e job after smoke (setup-bun, runner Chrome). Done 30689ec (setup-bun v2, upload-artifact v7 on failure). Not run on GitHub: no remote.
- [x] ITER-57 merge the two ConfirmDialog near-copies into `components/confirm-dialog.tsx`. Done c39e1b3.
- [x] ITER-58 readiness gate: 770 passed / 8 skipped, builds, smoke ok, e2e 9/9.
- [x] ITER-59/59b branch-review fixes: webhook.create reasons `url_blocked`/`webhook_limit`/`event_type_invalid` (whitelisted like send_blocked), `--hookTimeout 60000` in PGlite test scripts, e2e hermetic (`.invalid` host, pinned env, `down -v`, 429 retry), CI timeout. Done 83f5efa, d5ee651.
- [x] ITER-53b/c: bun discovers `*.e2e.test.ts`; root-caused a worker crash on a fresh `.env.example` (`@ai-sdk/openai` throws at import on `OPENAI_BASE_URL=""`), fixed with a compose default. Done 0d184fa, 62fab96.

## One dev environment and main takeover (2026-12-04, Stage: done)

- **Assumption (default, user may override):** "main has changes" means the local `main` tip; dev and main take turns on the same loopback URLs (`3000/8080/8081`), and one env file serves both.
- **Problem:** dev had no one-command hot reload, staging used different ports, and the deploy script lived outside the repo.
- **Solution:** `pnpm dev` starts Postgres + migrations + four watchers. `scripts/deploy.sh` promotes `main` to the same ports. Cron calls it every minute through an external launcher that archives committed `main`, so an uncommitted worktree cannot change what deploys.
- **User stories:**
  1. As a developer, I want one command to see my changes with hot reload.
  2. As a developer, I want a merge to make `main` take over the same URLs without me choosing a port.
  3. As a developer, I want my checkout and uncommitted work untouched.
  4. As a developer, I want a failed build or health check to leave the previous build running.
  5. As a developer, I want staging data to survive redeploys, with a dump before migration.
  6. As a developer, I want one command to see the active mode, SHA and health.
- **Decisions:** `scripts/dev.sh`, `scripts/deploy.sh`, `scripts/stack.sh` and `compose.staging.yaml` live in the repo; state, backups, releases, logs, PID and the active-mode marker stay in `~/temari-staging`. Root `.env` is the only env file; scripts own the two mode differences (`EMAIL_PROVIDER`, `SIGNUP_ALLOWLIST`) and derive `DATABASE_URL`. Deploy sets `EMAIL_PROVIDER=resend` and `SIGNUP_ALLOWLIST` from `STAGING_SIGNUP_ALLOWLIST`; `health_ok` asserts both in the running containers. The existing staging DB names are kept, so no role/data migration was needed. Build-time URLs are declared in `Dockerfile`, not patched per release.
- **Test seams:** `bash -n`, `docker compose config`, `bash scripts/deploy.sh check`, HTTP health on the shared ports, and `pnpm dev` reaching `/health`.
- **Operator surface:** `pnpm dev`, `pnpm main`, `pnpm stack status`, `pnpm dev:stop`. The heartbeat at `~/staging/status.json` now includes `mode`; the Mac ports mod can ignore its extra field. Staging binds loopback on `3000/8080/8081`; dev also exposes Postgres on `:5432`. Dev OTP codes print in the worker output.
- No new test framework for shell scripts.
- **Out of scope:** cloud/CD, HTTPS, automatic schema rollback, one literal port for all three apps, smoke/e2e sharing the active stack (they still own the ports).

### Backlog

- [x] ITER-64 single env contract: root `.env`, URL defaults in `Dockerfile`, mode defaults in scripts (verify: `docker compose config`).
- [x] ITER-65 dev command: `scripts/dev.sh` + `scripts/stack.sh`, pinned panel/landing ports, migrations before watchers (verify: HTTP health on shared ports).
- [x] ITER-66 repo-owned deploy: move script and overlay into the repo, external `git archive main` launcher, 1-minute cron (verify: `bash -n`, `crontab -l`).
- [x] ITER-67 mode-aware takeover: active-mode marker, no-op when dev is active and SHA is unchanged, stop dev only after build/dump succeed (verify: `check`, force deploy).

### Polish

- No screen/component is touched except pinned dev-server ports; `impeccable` critique is not applicable and is not installed on this host.
- [x] P0 doc drift: `CLAUDE.md` and this section name the new commands and ports.
- Risks left as-is: build output is appended verbatim to `deploy.log` (rotate if it grows); `check` reports `DOWN` without a cause (inspect `docker compose ps`); rollback restores the previous image but not the old schema; Astro picks the next port if `8081` is busy, so stop the other mode first.

## Long-lead items (start now; M1-f and M2 depend on them)

- Meta Business verification + app review for `leads_retrieval` (Lead Ads); Twilio WhatsApp sender registration.
- Privacy notice (MX) and GDPR texts (ES), including the AI-disclosure line and opt-in wording for Lead Ads forms.
- Portal lead emails: collect real samples from Idealista, Fotocasa, Inmuebles24 and Lamudi to build the default parsers.

## Later phases

See `docs/vision.md` §Phases. Do not start phase 1 work before the M5 metric is read.

## Prove (2026-12-04)

Driver: `Bun.WebView` (no `scripts/agent-browser/` in this repo). One script per
walk, report-only. Tape: `plan/evidence/<runId>.steps.jsonl`; screenshots beside
it. Pi walks, Claude judges. No source fixes inside a walk; max 3 rounds.

### Walk 1 — dev mode is usable with hot reload

Actor: solo developer with `pnpm dev` running.
Start page: `http://localhost:8081/`.

1. Open the landing page and wait for the waitlist form. Assert it asks only for
   email (`name=email`, `type=email`). Screenshot the form.
2. Type `not-an-email` and submit. Assert the success message stays hidden and
   the input reports `validity.typeMismatch` — false if validation silently
   accepted junk.
3. Replace it with a fresh `prove-dev-*` email and submit. Assert
   `¡Listo! Te escribiremos cuando haya lugar.` appears, then assert exactly one
   row in `waitlist_entries` of the `temari-dev` database. False if the landing
   build args point at the wrong API or the dev DB is not migrated.
4. Open `http://localhost:8080/`, log in with a fresh `prove-dev-*` email using
   the OTP printed by the `temari-dev` worker, create the account if asked.
   Assert the inbox region is visible at `/` and still visible after reload —
   false if the API URL or session cookie origin drifted.
5. Resize to 390×844. Assert `scrollWidth <= innerWidth + 1` — false if the dev
   CSS has a desktop-only overflow.

### Walk 2 — main takeover owns the same URLs

Actor: solo developer after `pnpm main`.
Start page: `http://localhost:8081/`.

1. Submit a fresh `prove-main-*` email through the landing form. Assert the same
   success message and exactly one row in `waitlist_entries` of the
   `temari-staging` database. False if staging kept old build-time URLs.
2. Open `http://localhost:8080/`, enter an email outside
   `STAGING_SIGNUP_ALLOWLIST` and send the code. Assert it redirects to `/login`,
   the waitlist status appears, and the served JS bundle still targets API
   `:3000` and landing `:8081`. False if the built panel kept the old ports.
3. Assert the `temari-staging` compose project owns api/panel/landing and the dev
   watcher PID file is gone. False if dev still holds the ports.
4. Resize to 390×844 and assert no horizontal overflow.
