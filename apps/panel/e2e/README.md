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
```

With `E2E_BASE_URL` set, the API is still expected on port 3000, and the worker must run
with `EMAIL_PROVIDER=console` in a compose project named `temari-e2e` (override with
`E2E_COMPOSE_PROJECT`). The exit code of `pnpm e2e` is the exit code of `bun test`.

## Selector rule

Find controls only by accessible role + name (`byRole`, `click`, `fill`). `byRole`
queries Chrome's accessibility tree and marks the one match with a temporary
`data-e2e` attribute so Bun can click it. Zero or several matches is a failure:
a missing accessible name is an a11y bug in the panel — fix the component, never
add CSS classes, ids or test ids to make a test pass. Use `byRole(view, role,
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

Wrap each stage in `step(view, name, fn)`. On failure it writes
`apps/panel/e2e/artifacts/<name>.png` and `<name>.html` (git-ignored), then rethrows.

## Adding a flow

1. Add `<flow>.e2e.test.ts` here and import the helpers from `./lib`; `bun test
   apps/panel/e2e` discovers every flow file.
2. Use `login(view, email)` for authenticated flows; it creates the account if
   the OTP response asks for one. Use a unique email per run. Log in once per
   flow file in `beforeAll`; each test seeds its own unique data and starts from
   the inbox. The public OTP commands allow ten requests and ten verifications
   per minute per client IP; `login` retries their 429s for up to 70 seconds.
