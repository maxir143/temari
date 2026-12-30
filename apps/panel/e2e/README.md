# Panel e2e

Flows against a real stack: Postgres, API, worker and panel. The committed flows are `*.e2e.test.ts`. An agent can also drive the UI by hand, under the report-only rules below. Read this file before you drive anything.

The driver is `Bun.WebView`, which drives Chrome over CDP. There is no Playwright or Puppeteer dependency. It needs a Chrome binary that Bun can find (through `BUN_CHROME_PATH` or `PATH`). It runs locally only.

## Run

```sh
pnpm e2e                    # boots compose project temari-e2e, runs the flows, tears down
E2E_KEEP=1 pnpm e2e         # leave the stack up for debugging
E2E_BASE_URL=http://localhost:8080 E2E_API_URL=http://localhost:3100 pnpm e2e  # existing stack, no compose
```

- `scripts/e2e.sh` boots the stack, waits for it and runs `bun test apps/panel/e2e`.
- Port of record: `E2E_BASE_URL` (panel origin) and `E2E_API_URL` (API origin). When unset, the flows use the ports `scripts/e2e.sh` boots: panel 8080, API 3100. Never assume a literal port. Parallel stacks own their ports.
- An external stack needs both variables set. The caller owns its services. Its compose project name is `temari-e2e` unless `E2E_COMPOSE_PROJECT` says otherwise.

## Gate

- `pnpm e2e` gates. The committed flows assert with `test()` and `expect`. `scripts/e2e.sh` exits with the `bun test` exit code, so a failed assert fails the run.
- An agent that drives the UI in a session is report-only. It makes zero edits to `src/`, no commit or push, and no tests, build, lint or format while it drives. The caller fixes the code and the agent re-drives. Cap at three rounds, then report what still fails.
- Scripted e2e and infrastructure stay with the caller. The driver only drives the UI and reports.
- Drive local dev only. No credentials path exists anywhere else.

## Accounts and data

- Login creates the account through `account.create` as the operator (`OPERATOR_KEY` from env). It then stores the email in `localStorage['temari.account']` on `/cuenta`. Never read the DB, and never use a dev-only panel bypass.
- Create data through the UI. Insert rows directly only when the UI cannot produce the shape. Never touch a row you did not create.
- Confirm persistence in the DB, not just the toast.
- Plan branches before driving. An assertion is the contract: never loosen one to make a run pass. A wrong assertion is a finding.

## Selector rule

Find controls only by accessible role and name (`byRole`, `click`, `fill`). `byRole` queries Chrome's accessibility tree and marks the one match with a temporary `data-e2e` attribute so Bun can click it. Zero or several matches is a failure. A missing accessible name is an a11y bug in the panel: report it as `app bug`. The caller fixes the component. Never add CSS classes, ids or test ids to make a test pass.

Use `byRole(view, role, name, { exact: false })` when the accessible name holds more text than the label you want. Read status regions with `statusTexts(view)`: their accessible name is usually empty, so their text content is what a screen reader announces.

Gotcha: a re-render between the AX query and the CDP mark makes the node id stale. `byRole` re-polls.

## Accessibility rule

An a11y fix must help a screen-reader user, not just the test. Never add an `aria-label` that duplicates visible text, and never put one on a link or button whose visible content already gives a fuller name.

`expectAccessible(view, label)` injects axe-core once per WebView (also after navigations). It runs WCAG 2 A/AA, 2.1 A/AA and best-practice rules, and fails with every violation's id, impact, target selectors and html snippet. Call it at each distinct UI state a flow reaches. No rule is disabled by default. Pass `{ disabledRules: [...] }` only with a one-line reason at the call site.

## Failures and steps

Wrap each stage in `step(view, name, fn)`. Every step writes `apps/panel/e2e/artifacts/<name>-<n>.png` and `<name>-<n>.html` (git-ignored). Failures write `<name>-<n>-failure.png` and `.html` next to them, then rethrow. The incrementing suffix keeps repeated step names from clobbering each other.

Triage every failure with exactly one label, backed by evidence:

- **app bug**: the tape shows the app doing the wrong thing, or the DB disagrees with the UI. The caller fixes `src/`.
- **bad flow**: wrong step, label, order, missing wait, or a stale-render assert. The driver fixes the flow and re-drives that branch.
- **fixture trap**: data missing or malformed, or the row found is not the row made. The driver fixes the seed and re-drives.
- **environment**: stack down, port mismatch, or stale stack state. The driver fixes the prep and re-drives.
- **unlabeled**: the failure cannot be labeled. Report what you ruled out.

Severity floor: blocking and major are bugs. Minor, UX, UI, copy, i18n, a11y and perf go to deferred findings.

Report sections, in order: Scope tested / Passed / Bugs / Unlabeled / Deferred findings / Artifacts. Write `None` when a section is empty. Each bug carries severity, a one-line repro, evidence and a suspected `file:line`. Root cause stays with the caller.

## Flows

- Flows are improvised per task. A flow earns a committed file only when other flows depend on it (login, picker). One-off flows rot.
- `omnichannel.e2e.test.ts` starts a model stub container (`model-stub.mjs`) on the compose network. It answers the one model call the worker makes. The prompt, tools and session are real; only the completion is canned.

## Adding a flow

1. Add `<flow>.e2e.test.ts` here and import the helpers from `./lib`. `bun test apps/panel/e2e` discovers every flow file.
2. Use `login(view, email)` for panel flows. It creates the account through `account.create` with `OPERATOR_KEY` from the environment (a duplicate email is fine) and stores the email in `localStorage['temari.account']`. Use a unique email per run. Log in once per flow file in `beforeAll`. Each test seeds its own unique data and starts from the inbox.

Accessibility: `expectAccessible` runs axe checks on every flow state. Keep them passing.
