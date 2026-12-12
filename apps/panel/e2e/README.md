# Panel e2e

Agent-run flows against the real compose stack (Postgres, API, worker, panel).
No Playwright/Puppeteer dependency (Chrome still required): `Bun.WebView` drives Chrome over CDP.
It runs locally only; the runner's Chrome is found by Bun via PATH. The simulator flow (`simulator.e2e.test.ts`) is part of this single E2E suite.

## Run

```sh
export BUN_CHROME_PATH=$HOME/.local/chrome-deps/chrome  # host-specific wrapper
pnpm e2e                    # boots project temari-e2e, runs, tears it down
E2E_KEEP=1 pnpm e2e         # leave the stack up for debugging
E2E_BASE_URL=http://localhost:8080 pnpm e2e  # use an existing stack; no compose
E2E_BASE_URL=http://localhost:8080 E2E_API_URL=http://localhost:3100 pnpm e2e  # external stack, explicit API
```

`E2E_API_URL` is the API origin the tests call (webhook signatures, injected commands).
It defaults to `http://localhost:3100` when unset. External stacks must set **both**
`E2E_BASE_URL` (panel origin) and `E2E_API_URL` (API origin), since their ports are not
fixed. The worker must run with `EMAIL_PROVIDER=console` in a compose project named
`temari-e2e` (override with `E2E_COMPOSE_PROJECT`). The exit code of `pnpm e2e` is the
exit code of `bun test`.

## Walks

A walk is a real-browser user path — login, history, wizard, load — committed as
`walks.e2e.test.ts` (six CSV-import walks plus the inventory walk 7 today). `pnpm e2e` runs them with the rest of
the suite; there is no separate command and no flag.

They are deterministic because the stack is fresh: `pnpm e2e` boots its own compose
project on an empty Postgres volume, and the walks log in as the fixed accounts
`e2e-walk1..6@ejemplo.test`, allowlisted in `scripts/e2e.sh`. A walk that needs a
run-stamped account in this mode is a fixture trap.

Against a long-lived dev stack (files and learned templates persist) set
`E2E_WALK_TAG=<tag>` to suffix the accounts, and `E2E_WORKER_LOG=<path>` so the OTP comes
from the dev worker's log file instead of the compose `worker` log (`otpCode`).

Driver and artifacts are the same as the flows above: `Bun.WebView`, `BUN_CHROME_PATH`,
`apps/panel/e2e/artifacts/`.

Report-only: each assertion prints `PASS`/`FAIL` and the walk always finishes, so the
exit code proves nothing — read the log, all green is the gate. A `FAIL` is a finding:
diagnose it, fix it in its own ITER, and never patch the walk to hide an app bug.

## Selector rule

Find controls only by accessible role + name (`byRole`, `click`, `fill`). `byRole`
queries Chrome's accessibility tree and marks the one match with a temporary
`data-e2e` attribute so Bun can click it. Zero or several matches is a failure:
a missing accessible name is an a11y bug in the panel — report it as `app bug`;
the caller fixes the component, never add CSS classes, ids or test ids to make a
test pass. Use `byRole(view, role,
name, { exact: false })` when the accessible name contains more text than the
label you are looking for. Read status regions with `statusTexts(view)`: their
accessible name is usually empty, so their text content is what a screen reader
announces.

## Accessibility rule

An a11y fix must help a screen-reader user, not just the test. Never add an
`aria-label` that duplicates visible text, and never put one on a link/button
whose visible content already gives a fuller name.

`expectAccessible(view, label)` injects axe-core once per WebView (also after
navigations), runs WCAG 2 A/AA, 2.1 A/AA and best-practice rules, and fails with
every violation's id, impact, target selectors and html snippet. Call it at each
distinct UI state a flow reaches. No rule is disabled by default; pass
`{ disabledRules: [...] }` only with a one-line reason at the call site.

## Failures

Wrap each stage in `step(view, name, fn)`. Every step writes
`apps/panel/e2e/artifacts/<name>-<n>.png` and `<name>-<n>.html` (git-ignored);
failures write `<name>-<n>-failure.png` / `.html` alongside them, then rethrow.
The incrementing suffix keeps repeated step names from clobbering each other.

## Gate (report-only)

Zero edits to `src/`, no commit or push, no tests/build/lint/format while driving. The caller fixes and re-walks; cap at 3 rounds, then report what still fails.

- Use the ports of record — `E2E_BASE_URL` and `E2E_API_URL` when set, otherwise the ports `scripts/e2e.sh` boots; never assume a literal `localhost:3100` (parallel stacks own their ports).
- OTP comes from the worker log (`EMAIL_PROVIDER=console`), never from the DB or a bypass.
- Plan branches before driving. An assertion is the contract: never loosen one to make a run pass — a wrong assertion is a finding.
- Create data through the UI; insert rows directly only when the UI cannot produce the shape, and never touch a row you did not create.
- Confirm persistence in the DB, not just the toast. `step()` leaves a screenshot and HTML for every step (success or failure); that plus the DB read is the evidence.
- Flows are improvised per task; a flow earns a committed file only when other flows depend on it (login, picker). One-off flows rot.

Triage every failure with exactly one label, backed by evidence:

- **app bug** — tape shows the app doing the wrong thing, or DB disagrees with UI; caller fixes `src/`.
- **bad flow** — wrong step: label, order, missing wait, stale-render assert; fix the flow, re-drive that branch.
- **fixture trap** — data missing/malformed, or found row ≠ made row; fix the seed, re-drive.
- **environment** — stack down, port mismatch, expired session; fix prep, re-drive.
- **unlabeled** — cannot label; report what you ruled out.

Severity floor: blocking and major are bugs; minor, UX, UI, copy, i18n, a11y and perf go to deferred findings.

Report sections, in order: Scope tested / Passed / Bugs / Unlabeled / Deferred findings / Artifacts. Write `None` when empty. Each bug carries severity, one-line repro, evidence and suspected `file:line`; root cause stays with the caller.

## Adding a flow

1. Add `<flow>.e2e.test.ts` here and import the helpers from `./lib`; `bun test
   apps/panel/e2e` discovers every flow file.
2. Use `login(view, email)` for authenticated flows; it creates the account if
   the OTP response asks for one. Use a unique email per run. Log in once per
   flow file in `beforeAll`; each test seeds its own unique data and starts from
   the inbox. The public OTP commands allow ten requests and ten verifications
   per minute per client IP; `login` retries their 429s for up to 70 seconds.
   The OTP 429 retry in `lib.ts` is fixture prep, not a loosened assertion.
