# Testing

Mandatory rules, inherited from nolab-marketplace (`docs/structure/testing.md`, `CLAUDE.md`, `docs/structure/agent-browser.md`, `.pi/skills/test-agent/SKILL.md`). Where the source repo says `npm` and a different e2e driver, the local command replaces the name; the rule does not.

## Unit tests

- Docs are the spec — a test encodes behavior stated in `docs/`; a test written from the code can only confirm the code.
- Undocumented behavior → stop and ask for the rule or a doc update — never infer a rule from source.
- Flag a code-derived test when touched, but do not mass-rewrite — scope stays on the task.
- Test through the public interface (inputs and outputs), never internal helpers — internals change without a behavior change.
- An exported pure utility gets full coverage; a helper exported only so a test can reach it is internal — test it through the public module.
- Schema transforms and validators get valid, invalid and edge cases — that is where parsing fails.
- Service business logic: fake only the edges (DB, network, external APIs, clock) — faking the unit deletes the test's value.
- Skip React components, actions whose value is their DB side effect, and routing — their value is not a testable rule here.
- Co-locate tests beside the module; no test folders — a separated test drifts from the code it describes.
- Env vars needed at import time come from the shared setup file — server config parses the environment eagerly.
- Coverage is opt-in per listed file; add a newly tested file to the list; thresholds apply only to a coverage run, never CI — opt-in keeps CI fast.
- A validator declared inside a component is extracted to a sibling schema file and listed — the path of the component cannot cover it.
- A dead-code check warns, never fails — visible debt is not a gate.
- Seed scripts are not unit tested — one-shot bootstrap, not behavior.
- Adapter tests assert neutral outputs and secret exclusion; full vendor payload fields and URLs belong in the adapter README, not as behavioral assertions.

## The bar

A test earns its place only if it can fail when code violates documented behavior. Drop only the offending cases of a mixed file; delete the file only when nothing is left.

- **Parrots** — asserting a constant equals its own literal, iterating a list to assert its own values, restating source logic in the assertion; exception: a cross-constant invariant or a documented schema rule (FK action, CHECK, index) the compiler cannot check.
- **Tautologies** — "is defined", trivial snapshots, happy-path truthiness.
- **Structure-sensitive** — file layout, line/key/call order, internal call counts; a behavior-preserving refactor must not break a test. Exception: order the docs require.
- **Over-mocking** — faking modules inside the unit under test; if the assertion passes with the logic deleted, delete the test. Asserting a fake was called is not a result.
- **Assertions a swallowing mock cannot satisfy** — if the DB mock ignores the filter, record call arguments and assert the predicate itself, rendered through the SQL dialect (Drizzle objects are circular).
- **Exact prompt or template text** — assert structure, placeholders and safety guards; copy edits break literals.
- **Empty describe blocks** — the runner fails collection.

Prefer deep modules: a narrow public interface hiding auth, retries, mapping and error translation. A module that cannot be tested without mocking its own internals is a design smell — fix the interface, not the test.

## Running

- Agents run `pnpm test` and `pnpm typecheck` once, at the end of a task — repeated mid-task runs cost time on a shared machine.
- Never `pnpm build`, lint or format (nor a docs-check gate) — hooks and CI own those.
- Scripted e2e and infra stay with the caller; the e2e driver only walks the UI and reports.

## E2E gate

- Read `apps/panel/e2e/README.md` first; drive local dev only — no credentials path exists elsewhere.
- Use the port of record: `E2E_BASE_URL` when set, otherwise the ports `scripts/e2e.sh` boots. Never assume a literal `localhost:3100` — parallel stacks own their ports.
- Login reads the OTP from the worker/dev log, never from the DB or a dev-only bypass.
- Zero edits to `src/`, no commit/push, no tests/build/lint/format inside a drive — the drive is report-only.
- Plan branches before driving; an assertion is the contract — never loosen one to make a run pass; a wrong assertion is a finding.
- Prefer creating data through the UI; insert rows directly only when the UI cannot produce the shape; never touch a row you did not create.
- Confirm persistence in the DB, not just the toast.
- Every step leaves a screenshot and a replayable artifact (`step()` writes PNG + HTML).
- Flows are improvised per task; a flow earns a committed file only when other flows depend on it (login, picker) — one-off flows rot.
- Triage every failure with exactly one label, backed by evidence: **app bug** (app does wrong thing, or DB disagrees with UI — caller fixes `src/`), **bad flow** (wrong label, order, missing wait — driver fixes the flow), **fixture trap** (data missing/malformed, or found row ≠ made row — driver fixes the seed), **environment** (stack down, port mismatch, expired session — driver fixes prep), **unlabeled** (cannot label — report what you ruled out).
- Severity floor: blocking and major are bugs; minor, UX, UI, copy, i18n, a11y and perf go to deferred findings.
- Report sections: Scope tested / Passed / Bugs / Unlabeled / Deferred findings / Artifacts. `None` when empty; each bug carries severity, one-line repro, evidence and suspected `file:line` — the caller owns root cause.
- Cap three rounds; then stop and report what still fails.

## Walks (e2e walks del panel)

- A walk is a committed real-browser user path (`apps/panel/e2e/walks.e2e.test.ts`), not a unit behavior — it encodes what a user does through the UI, so it earns a file where a flow does not.
- Walks are deterministic because the stack is fresh: own compose project, empty Postgres volume per `pnpm e2e` run, fixed accounts allowlisted in `scripts/e2e.sh` — an assertion that depends on a previous run is a fixture trap.
- `E2E_WALK_TAG` and `E2E_WORKER_LOG` are the only escape hatches, for a long-lived dev stack — the compose stack needs neither.
- CI does not run walks, same as the rest of e2e — they need compose, a real Chrome and minutes, and CI owns typecheck plus unit tests.
- A panel flow change that a walk covers updates that walk in the same change — a stale walk fails on the next run and hides the real regression.
- Walks report `PASS`/`FAIL` per assertion and always finish — the exit code proves nothing, so all green is the gate and any `FAIL` is a finding reported, never a reason to loosen the walk.
