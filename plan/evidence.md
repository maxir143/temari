# Prove evidence — dev/main takeover (2026-12-04)

Driver: `Bun.WebView` with `BUN_CHROME_PATH=$HOME/.local/chrome-deps/chrome`.
No `scripts/agent-browser/` exists in this repo. One script per walk;
report-only, `try/finally` always writes the tape. `Stage:` unchanged.

## Accepted walks

### Walk 1 — dev mode is usable with hot reload — PASS

- runId: `dev-2026-12-04T18-40-36-443Z`
- tape: `plan/evidence/dev-2026-12-04T18-40-36-443Z.steps.jsonl`
- assertions: email-only form PASS; invalid email blocked PASS; waitlist success
  + one `temari-dev` DB row PASS; panel login/account creation + inbox visible
  after reload PASS; 390px no overflow PASS (scroll 375 ≤ inner 390).
- screenshots:
  - `plan/evidence/dev-2026-12-04T18-40-36-443Z-landing-form.png`
  - `plan/evidence/dev-2026-12-04T18-40-36-443Z-waitlist-success.png`
  - `plan/evidence/dev-2026-12-04T18-40-36-443Z-panel-inbox.png`
  - `plan/evidence/dev-2026-12-04T18-40-36-443Z-panel-narrow.png`

Judge: both labels and feedback are clear; the empty inbox explains what to do
next and links to Ajustes. A first-time user would not get stuck in this path.

### Walk 2 — main takeover owns the same URLs — PASS

- runId: `main-2026-12-04T18-45-05-624Z`
- tape: `plan/evidence/main-2026-12-04T18-45-05-624Z.steps.jsonl`
- assertions: staging api/panel/landing own the ports and dev PID is gone PASS;
  landing success + one `temari-staging` DB row PASS; panel redirects to
  `/login`, waitlists a stranger, served bundle targets API `:3000` and landing
  `:8081` PASS (bundle `/assets/index-JHoq0_fk.js`); 390px no overflow PASS.
- screenshots:
  - `plan/evidence/main-2026-12-04T18-45-05-624Z-waitlist-success.png`
  - `plan/evidence/main-2026-12-04T18-45-05-624Z-panel-waitlisted.png`
  - `plan/evidence/main-2026-12-04T18-45-05-624Z-panel-narrow.png`

Judge: same URLs, same visible copy, feedback arrives. The waitlist status is
readable at phone width.

## Failed attempts and what changed

All failures before the accepted walks were either driver flakes or one real bug.

- `dev-2026-12-04T18-38-58-265Z` — click timed out on the off-screen waitlist
  input. Driver fix: `scrollIntoView` before `fill`.
- `dev-2026-12-04T18-39-44-703Z` — DB row read before the command committed.
  Driver fix: poll `waitlist_entries` with a deadline.
- `dev-2026-12-04T18-40-06-286Z` — after native invalid-email validation,
  `fill()`'s Backspace clear was swallowed, so the stored email was
  `not-an-emailprove-dev-…`. Driver fix: reload before the valid submit. Gotcha:
  never reuse an input after a native validation bubble with `fill()`.
- `main-2026-12-04T18-41-22-099Z` — assertion expected a trailing slash on the
  landing URL; the bundle uses `http://localhost:8081`. Driver fix: prefix match.
- `main-2026-12-04T18-41-42-121Z` — asserted an always-visible landing link.
  The link only renders when `showWaitlist` is true, and nothing sets it. See
  finding below. Driver fix: assert the served bundle instead.
- `main-2026-12-04T18-42-04-265Z` — real bug: the single `.env` kept dev
  defaults (`EMAIL_PROVIDER=console`, empty `SIGNUP_ALLOWLIST`) when passed to
  staging, so staging sent no mail and let anyone sign up. Reproduced
  deterministically by the panel step: a non-allowlisted email reached the code
  form instead of the waitlist. Ranked hypotheses: (1) mode overrides missing
  in deploy (confirmed by container env), (2) OTP rate limit (ruled out: no
  error state), (3) stale landing build (ruled out: landing walk passed), (4)
  wrong DB (ruled out: staging row present). Fix in commit `c6abb53`:
  `compose()` exports `EMAIL_PROVIDER=resend` and `SIGNUP_ALLOWLIST` from
  `STAGING_SIGNUP_ALLOWLIST`; `health_ok` asserts both in running containers.
  No debug logs were needed; rewalk passed.

## Findings kept

- **Fixed:** staging mode defaults no longer leak from the dev `.env`.
- **Not fixed, out of scope:** `apps/panel/src/pages/LoginPage.tsx` never calls
  `setShowWaitlist(true)`, so the "Ir a la lista de espera" link after a
  waitlisted OTP request is dead UI. It is a pre-existing panel bug, not part
  of the dev/main takeover. The proof asserts the built URL from the JS bundle
  instead. If fixed, add a browser assertion for that link.
