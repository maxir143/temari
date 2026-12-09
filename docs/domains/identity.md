# Identity

Terms are defined in [glossary](../glossary.md).

## Purpose

Turn an email into a scoped [API key](../glossary.md) for one [Account](../glossary.md), without passwords. Integrations use a Bearer key; the panel uses a short-lived, cookie-backed key.

## Rules

- **An OTP request never reveals whether an email belongs to a User, except that a non-empty `SIGNUP_ALLOWLIST` answers `waitlisted: true` for a non-allowlisted email with no User** — account enumeration is a privacy leak and a targeting list; the allowlist exception is the accepted cost of waitlisting in one step.
- **`SIGNUP_ALLOWLIST` (comma-separated, case-insensitive; empty = open) is checked at `auth.otp_request`, not only after a valid code** — a new email outside a non-empty allowlist becomes a [Waitlist entry](../glossary.md), gets no code and receives `waitlisted: true` in the response, so people who cannot sign up get no OTP mail and join the waitlist in one step; `auth.otp_verify` keeps the check as a backstop. Accepted cost: the response reveals that a non-allowlisted email has no User.
- **Codes are short-lived, hashed at rest and capped on attempts and requests** — a numeric code is guessable and the inbox is a free resource unless both paths are capped.
- **At most 3 OTP codes per 10 minutes, each valid 10 minutes, at most 5 attempts per code and 10 attempts per hour** — a numeric code is guessable and the inbox is a free resource unless both paths are capped.
- **A panel session lasts 12 hours** — XSS cannot read the key and the Origin check blocks cross-site requests that carry it.
- **Compare codes in constant time and consume one only on success** — timing and early consumption turn a capped check into an oracle.
- **Verification creates the User, owner Account and membership in one transaction** — a partially onboarded tenant cannot use any Command.
- **An API key is bound to one Account and its rights are its scopes ∩ its creator's current role** — revoking a User's role must not leave a key with more power than the User.
- **Keys are shown once and stored as a hash with a visible prefix** — the prefix supports support lookups without making the key recoverable.
- **Panel session keys expire in 12 hours and live only in an httpOnly SameSite=Strict cookie, accepted with an allowlisted Origin** — XSS cannot read the key and the Origin check blocks cross-site requests that carry it.
- **A session key never carries `apikeys:write`** — a browser XSS must not turn a 12h cookie into a permanent integration key.
- **Expired `panel session` keys are purged on the next login of the same User** — no scheduler is needed and cleanup stays bounded to that User.
- **`CORS_ORIGINS` lists panel origins only** — the landing page joins the waitlist with uncredentialed CORS and has no session cookie; the panel and API must be same-site or a Strict cookie cannot persist.
- **Every tenant Command runs as the app DB role with `app.account_id` set in that transaction** — one DB role can serve many Accounts only if the scope is explicit and local.
- **RLS fails closed when `app.account_id` is unset** — a missing scope must hide rows, not expose them.
- **An idempotency key belongs to one Account and one Command** — retries must replay the same result, never a different write.
- **Never log codes, keys or payloads outside the console mailer** — logs are the easiest place to leak a credential, and the console mailer is the only mail provider.
- **OTP mail carries the outbox event id as its idempotency key** — an at-least-once retry must not deliver a second code.
- **A setup key is a `setup`-kind key with a 24h expiry and no `apikeys:write` scope, and it cannot call `apikey.setup_issue` or `apikey.exchange`** — an agent holding it must be able to run first-time setup but never mint or exchange credentials; TTL bounds a stolen key, and handler checks (not only scopes) keep the agent out of the key lifecycle.
- **Exchanging a setup key is a panel action by the account owner: it revokes the setup key and issues a permanent key in one transaction, shown once in the panel** — the permanent key never transits the agent or the conversation; the user pipes it into the agent's config themselves. Setup keys are single use: once exchanged they are dead, and the panel can mint a new one of either kind, clearly labeled temporary vs permanent.
- **The agent setup guide is served once per account and persisted (`setup.start`)** — determinism: repeated agent runs must not restart or duplicate onboarding; step completion in `setup.status` is derived from real account state, never agent-marked, so it cannot be faked by prompt injection.

## Decisions

### OTP instead of passwords or sessions

- **Problem:** a headless API needs to onboard a User without a password reset flow or server-side session store.
- **Choice:** request an email OTP through the [Outbox](../glossary.md), then verify it to mint an API key for one Account.
- **Keep aligned:** [auth commands](../../packages/contracts/src/commands/auth.ts), [apikey commands](../../packages/contracts/src/commands/apikey.ts), [OTP event](../../packages/contracts/src/events/auth.ts), [key authorization](../../packages/core/src/identity.ts).

### Panel session instead of a browser-held key

- **Problem:** the panel needs authenticated API calls without exposing a long-lived Bearer key to browser script.
- **Choice:** `auth.otp_verify {session: true}` mints a 12h key named `panel session`, returns no `api_key` in the body and sets `tmr_session` as an httpOnly cookie; `auth.logout` revokes that key and clears the cookie; a request that carried the cookie but fails auth gets the cookie expired in the 401 response, so a stale session prunes itself and the panel lands on login instead of asking the user to clear their browser.
- **Keep aligned:** [contracts](../../packages/contracts/src/commands/auth.ts), [API auth](../../apps/api/src/auth.ts), [API routes](../../apps/api/src/app.ts).

### One tenant scope for every write

- **Problem:** API, worker and assistant share one DB role; a forgotten filter would cross tenants.
- **Choice:** set `app.account_id` with a local setting inside the command transaction and enforce it with RLS on the app role.
- **Keep aligned:** [scope helper](../../packages/core/src/db/scope.ts), [schema](../../packages/core/src/db/schema.ts), [baseline migration](../../packages/core/drizzle/), [command pipeline](../../packages/core/src/pipeline.ts).

### Console mailer only

- **Problem:** a real email vendor would leak OTP codes into the local workflow and add a credential to operate.
- **Choice:** the worker has one mailer that prints the whole mail to the log. OTP is readable from the worker output; wire a vendor adapter when delivery to real users starts.
- **Keep aligned:** [worker mailer](../../apps/worker/src/email.ts), [worker env](../../.env.example).

### Idempotency in the command context

- **Problem:** clients and providers retry the same request; a retry that creates a second row corrupts dedup.
- **Choice:** carry the key from the HTTP header into `CommandContext` and store the result per Account and Command name.
- **Keep aligned:** [API middleware](../../apps/api/src/app.ts), [pipeline](../../packages/core/src/pipeline.ts), [idempotency table](../../packages/core/src/db/schema.ts).
