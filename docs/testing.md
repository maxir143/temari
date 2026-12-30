# Testing

Rules for unit tests and for running them. The panel e2e rules live in `apps/panel/e2e/README.md`. Seed data rules live in `docs/seeding.md`.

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
- A validator declared inside a component is extracted to a sibling schema file — the path of the component cannot cover it.
- Adapter tests assert neutral outputs and secret exclusion; full vendor payload fields and URLs belong in the adapter README, not as behavioral assertions.
- The seed CLI has no unit test: it is a one-shot bootstrap, not behavior. The scenarios it runs are tested (`packages/core/src/seed/seed.test.ts`).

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
- CI runs the unit tests per package, with core and worker split in shards.

## End to end

- The e2e suite is `pnpm e2e`. Its exit code is the gate: the committed flows assert with `expect`, and a failed assert fails the run.
- An agent that drives the UI by hand is report-only. Its rules are in `apps/panel/e2e/README.md`.
