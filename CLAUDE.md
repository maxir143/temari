# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Status

Temari is a headless real-estate CRM for Mexico and Spain. Its core is an autonomous AI lead assistant. V1 is the brain and the orchestrator: any host plugs in through the API, MCP and signed webhooks; vendor connectors are a later SaaS layer. **Pre-release, in active development.** There is no prod and no staging, and no data to preserve: breaking schema and API changes are fine, and a schema change resets the DB (`pnpm db:reset`) instead of shipping a backfill. The working milestone lives in local, gitignored `plan/PLAN.md`.

## Commands

pnpm 12 via corepack (`corepack enable`). Node 24.

- `pnpm install --frozen-lockfile` — install. pnpm blocks packages younger than its minimum release age: pin the previous version, never add `minimumReleaseAgeExclude`. Build scripts need an `allowBuilds` entry in `pnpm-workspace.yaml`.
- `pnpm test` / `pnpm typecheck` — the only gates agents run, once at the end of a task (see Testing below). Packages test in parallel; CI runs one job per package, core and worker split in shards.
- `pnpm lint` — oxlint (correctness rules). CI owns it; agents never run it. `pnpm format` (oxfmt) is manual only.
- `scripts/dev.sh` derives `DATABASE_URL`; do not put it in `.env`.
- `OPERATOR_KEY` — root credential that creates accounts and, with `X-Account`, acts on any account; unset disables the operator surface. `scripts/stack.sh` requires it in `.env`; the panel dev proxy and e2e use it.
- `WEBHOOK_ALLOW_PRIVATE` — `1` for local dev: allows http and private webhook URLs at save and fetch time. `pnpm e2e` forces it empty.
- `SEED_EMAIL`, `LLM_PROVIDER` / `LLM_APIKEY` / `LLM_MODEL` (`LLM_BASE_URL` only for `openai_compatible`) — read only by `pnpm seed` / `pnpm db:reset <scenario>`: the seeded account's email is `SEED_EMAIL` (default `seed-<scenario>@ejemplo.test`) and gets its chat model bound. e2e never reads them.
- `pnpm secrets:reencrypt` — rewrite every stored ciphertext under `SECRETS_KEY` after a key change (`SECRETS_KEY_PREVIOUS` = old key, decrypt only); steps in `docs/deploy.md`.
- `pnpm e2e` — the single local E2E surface: real Postgres, API, worker and panel driven by Bun.WebView. Runs only locally; CI runs typecheck and unit tests. It owns ports `3100/8080/8081` and Postgres `5433`.

## Dev environment

Setup, reset and seed always run through these commands, in this order. Do not start Postgres, migrate or seed by any other path.

1. First time: `corepack enable && pnpm install --frozen-lockfile`, `cp .env.example .env`, set fresh `POSTGRES_PASSWORD`, `APP_DB_PASSWORD`, `SECRETS_KEY` (`openssl rand -base64 32`) and `OPERATOR_KEY` (`openssl rand -hex 32`); `scripts/stack.sh` requires `OPERATOR_KEY`. One `.env` serves dev and e2e; there is no `.env.dev`. Optional: `SEED_EMAIL` and `LLM_*` for the dev seed. Never put `DATABASE_URL` in `.env`: the scripts derive it.
2. On: `pnpm dev` — each worktree gets a dev slot N (1–5) on first `pnpm dev`; ports api `31N0`, panel `31N1`, landing `31N2`, Postgres `31N3` (api serves `/openapi.json`). Off: `pnpm down` (watchers, dev Postgres, e2e stack). State: `pnpm stack` shows the slot and ports. `pnpm stack release` frees the slot and drops its DB. Max 5 slots across all worktrees; a deleted worktree's slot is reclaimed automatically.
3. Reset: `pnpm db:reset [scenario]` — wipe the dev DB, migrate, and seed the scenario if given. Run it after any change to `packages/core/drizzle/` (yours or pulled). The dev DB is disposable; never write a backfill.
4. Seed: `pnpm seed` lists scenarios; `pnpm seed <scenario>` seeds the dev DB. Once per reset: a second run fails by design. Seeds write only through commands; rules in `docs/seeding.md`. Login: the seed prints the account email and API key; the email is `SEED_EMAIL` (or `seed-<scenario>@ejemplo.test`).
5. Schema change: edit `packages/core/src/db/schema.ts`, then `pnpm --filter @temari/core db:squash` (one baseline migration until prod; never hand-edit generated SQL), then `pnpm db:reset <scenario>`. Tenant RLS lives in `schema.ts` (`pgPolicy`); what drizzle cannot express lives in `packages/core/src/db/security-pre.sql` and `security.sql`.
6. A new creatable entity ships with its seed factory in the same change.
7. E2E owns ports `3100/8080/8081` and Postgres `5433`; dev slots never use them.
8. New worktree: `pnpm worktree <name>` — creates `../worktrees/temari/<name>` on branch `<name>` from `main`, copies the local files (`.env`, `.claude`, `.agents`, `skills-lock.json`, `apps/landing/.impeccable`), links `plan/` to this checkout's and installs. Its first `pnpm dev` claims its own dev slot.

## Git

- Agents and humans work on a branch, push it, and a human opens the PR to `main`. Direct push to `main` is rejected (GH013).
- Before a push: `pnpm test` and `pnpm typecheck` green. CI runs on pull requests and on pushes to `main`.
- History is disposable until launch: it gets folded into one commit when Temari moves to prod.

## Layout

Each app has a README next to its code.

- `packages/contracts` — zod schemas for commands and events. This is the public API.
- `packages/core` — Drizzle schema, migrations, `executeCommand`, outbox claim/done/fail. `@temari/core/testing` gives a PGlite db.
- `packages/adapters` — edge mapping code: CSV mapping. No transports or vendor connectors; the host owns every channel.
- `apps/api` — Hono. Generates one `POST /v1/commands/<name>` route per contract command.
- `apps/worker` — drains the outbox into `subscribers.ts`.
- `apps/panel` — Vite React SPA, Spanish UI, private dev helper (no auth, account by email).
- `apps/landing` — Astro landing page.
- A new command needs: a contract in `contracts` plus a catalog entry, and a handler in `core/src/commands`. The typecheck fails if the handler is missing. The API route appears automatically.

## Read before working

- local, gitignored `plan/PLAN.md` — current milestone, assumptions, open decisions. This is task memory: update it as work moves; absent in a fresh clone.
- `docs/testing.md` — mandatory unit-test rules. The e2e rules are in `apps/panel/e2e/README.md`.
- `docs/seeding.md` — seeding factories, scenarios, determinism; add a factory with every new creatable entity.
- `docs/vision.md` — product, market, phases, legal ground rules.
- `docs/deploy.md` — self-host checklist behind your own reverse proxy.
- `docs/architecture.md` — system shape, module interfaces, command pipeline, event envelope, decisions D1–D9.
- `docs/model.md` — concept map, state machines and cross-domain invariants; update it in the same change as a new entity, relation or transition.
- `docs/heuristics.md` — rules for recurring problems, each with its why.
- `docs/domains/webhooks.md` — webhook and lane rules; event fields are in `apps/worker/src/WEBHOOKS.md`.
- `docs/domains/assistant.md`, `assistant-tools.md`, `assistant-guards.md`, `assistant-schedule.md`, `assistant-handoff.md`, `assistant-settings.md` — the assistant, split by topic.
- `docs/glossary.md` — the only place terms are defined. Use these words in code, UI and docs.

## Non-negotiables

- Every write is a `core` command. UI, API, MCP and assistant share one path (D1).
- Side effects go to the outbox in the command's transaction. The worker runs them (D2).
- Vendor code stays in adapters. Core sees neutral shapes only (D3).
- Lead stage and assistant state are separate fields (D4).
- Public schemas (commands, events, MCP tools) live in `packages/contracts`. Docs for them are generated, never hand-written (D5).
- "Event" means an outbox/outbound event. Calls, appointments and notifications are **activities**.
- Every tenant row has `account_id`, and access goes through the scoped helper.
- Never add a feature without naming the phase metric it moves.

## Testing

- A test encodes documented behavior; undocumented behavior → ask for the rule or a doc update, never infer it from source. Test through public interfaces only. A test earns its place only if it can fail on a documented-behavior violation; see `docs/testing.md` for the full policy and anti-pattern list.
- Agents run `pnpm test` + `pnpm typecheck` once, at end of task; never build/lint/format. E2E is report-only: no `src/` edits, no commit, no fixes; caller fixes and re-walks, three rounds max.

## Docs system

- `docs/` holds rules, decisions and vocabulary. It holds no versions, counts or status. Max 200 lines per file; `pnpm check:docs` checks it in CI.
- Rule format: `rule — why`. Decision format: problem, choice, what to keep aligned.
- Add `docs/domains/<entity>.md` when an entity is built, not before.
- Contract docs (a handler's envelope, an adapter's quirks) go in a README next to that code.
- Mark known shortcuts in code as `shortcut: <limit>, <when to upgrade>`. Grep for them to list the debt.
- If code and docs disagree, fix one of them in the same change.
