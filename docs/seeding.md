# Seeding

Realistic, deterministic data for unit tests, local dev and e2e. Code: `packages/core/src/seed/`, public API re-exported from `@temari/core/testing`.

## Rules

- Seed only through `executeCommand` (D1) — a raw insert skips validation, events and RLS, so the data would lie about what the product can produce.
- Account creation goes through `account.create` as the operator and returns the owner key once — it is the same bootstrap path a host takes.
- One factory per entity, returning a typed handle (ids plus the values a test asserts on) — tests assert on handles, never on re-queried guesses.
- A factory takes `(ctx, overrides?)`, builds input with the scenario's faker, and calls one contract command — the contract is the only shape that stays valid.
- A new entity that has a command gets a factory in the same change — otherwise scenarios silently omit it.
- A scenario is named after what it lets you test (`mx-broker`, `es-empty`), not who wrote it — the name is how a test finds it.
- Each scenario fixes its faker seed, locale and ref date (`setDefaultRefDate`) — same scenario, same names, phones and emails on every run.
- Ids are time-based (`newId()`) and differ per run; never assert on them across runs — only faker values are stable.
- The seeded account email is `SEED_EMAIL` when set, else `seed-<scenario>@ejemplo.test`; the seed prints the account email and API key — a fixed default keeps the account findable, the override lets a developer use their own inbox.
- The dev seed binds the account's chat model from `LLM_*` when set — why: proving the assistant locally needs a real model without hand setup.
- Pin `@faker-js/faker` to an exact version — an upgrade changes the output for the same seed.
- `SEED=<n>` overrides the seed to explore other data; the scenario's own seed stays the default for tests.
- Do not seed twice into one database — the scenario email is unique to the first account; reset first.
- Appointments are booked relative to the real clock (the command refuses the past); they are the one non-faker time value.

## Scenarios

| Name | Locale | Contents |
|------|--------|----------|
| `mx-broker` | `es_MX`, MX, `America/Mexico_City` | 1 project, 6 properties (3 in the project), 2 zones (1 alias, 1 group), 12 leads (6 new, 2 contacted, 2 appointment, 2 trash), 3 conversations, 6 knowledge notes (4 general, 1 complaint, 1 legal), 3 assistant playbooks (webchat_profile, property_visit, property_info), 2 lead visits linked to properties and 1 busy-time booking with no lead, 2 lead interests, an open question on a contacted lead, lead log entries on a contacted lead |
| `mx-multi-agent` | `es_MX`, MX, `America/Mexico_City` | 2 calendars (default and `madrid`), 4 assistant playbooks (`mx_sales`, `es_online` in English on `madrid` with online meetings, `building`, `fractional`), 9 properties (homes tagged `mexico`, `espana` and `fractional`, one building with 3 units), 4 new leads, one per playbook, each with its language and scope |
| `es-empty` | `es`, ES, `Europe/Madrid` | account only |

## Use

- Unit: `const handle = await seedScenario(db, 'mx-broker')` — returns account, projects, properties, leads by stage and conversations.
- Local dev: `pnpm seed <name>` seeds the dev DB; it prints the handle as JSON. `pnpm seed` lists the scenarios. An unknown name exits 1. No `DATABASE_URL` needed: `scripts/stack.sh` derives it. It reads `SEED_EMAIL` and `LLM_*` from `.env`; status lines (`model: ...`) go to stderr, the account email, API key and handle JSON to stdout.
- `pnpm db:reset <scenario>` = reset + seed in one step.

## Add a scenario

1. Add a `Scenario` to `scenarios.ts`: seed, ref date, locale, country, timezone, `run(ctx)` composed from factories.
2. Register it in the `scenarios` map; the test and the CLI pick it up.
3. Document it in the table above with what it lets you test.

## Add a factory

Add it to `factories.ts` next to the others; call one contract command; return a handle. Compose it in a scenario.
