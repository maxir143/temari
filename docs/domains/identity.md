# Identity

Terms are defined in [glossary](../glossary.md).

## Purpose

Core authenticates API keys only. The operator key bootstraps accounts and can act on any account; account keys carry scopes for integrations and MCP. Auth, sign-up and people are the host's layer.

## Rules

- **The operator key comes from env `OPERATOR_KEY` and compares in constant time** — a root credential lives only in the host's environment and must not leak through timing.
- **With `OPERATOR_KEY` unset, an operator-shaped Bearer gets 401; an account key calling `account.create` gets 403** — a missing env must close root access, never open it.
- **The operator key is never accepted on MCP** — MCP authenticates per-account `tmr_` keys only.
- **`account.create` is operator-only** — bootstrap is the root boundary, not a tenant scope.
- **`account.create` lowercases the email, rejects duplicates with 409 `conflict` (`reason: account_exists`), and returns the owner key once with all scopes** — the email is the account identity, and the returned secret is shown once.
- **Operator with `X-Account: <email or account id>` acts on that account with all scopes as actor `operator`; operator without it can only call operator-access commands** — one root credential administers any tenant without minting keys; an unknown account is 404.
- **A key is `tmr_` prefixed, shown once and stored as a hash with a visible prefix** — the prefix supports support lookups without making the key recoverable.
- **An API key is bound to one Account and its rights are its stored scopes** — no creator rights exist to intersect; revoking a key simply stops its authentication.
- **`apikey.issue` requires `apikeys:write` and every requested scope must be within the caller's scopes (or all for the operator)** — a key must never mint rights it does not hold.
- **Key lifecycle is API-only** — MCP never exposes `apikey.issue`, `apikey.revoke` or any `apikeys:write` command, so a key never enters an LLM session.
- **`apikey.revoke` only revokes keys of the caller's account and takes effect immediately; `apikey.list` returns display-safe rows** — cross-account revocation is refused, and the raw key cannot be recovered after issue.
- **Every tenant Command runs as the app DB role with `app.account_id` set in that transaction** — one DB role can serve many Accounts only if the scope is explicit and local.
- **RLS fails closed when `app.account_id` is unset** — a missing scope must hide rows, not expose them.
- **An idempotency key is unique per Account and key; the same key on another command is `idempotency_conflict`; a stored result replays only within 24h and an older row is overwritten** — retries must replay the same result, never a different write, for a bounded window.
- **MCP derives its idempotency key server-side as `mcp:` + sha256(api_key_id, JSON-RPC request id, tool, canonical args)** — JSON-RPC ids restart per connection, so the key id and args keep one session's retry from replaying another's result.
- **For `api_key` and `operator` callers, a repeated key with another body is a 409 `idempotency_conflict`; the body is compared as canonical JSON (keys sorted, undefined dropped), so key order never matters** — a retry with a changed payload must not silently return the first write's result. Worker and assistant keys skip this check, because their retries may carry other model text and must replay.
- **The API documents `Idempotency-Key` (1 to 200 characters) on every command route and `X-Account` (operator key only) on every command and query route** — clients see both headers in `/openapi.json`; runtime behaviour is unchanged.
- **A one-time secret output is never replayed from an idempotency row** — `account.create`, `apikey.issue` and other secret-returning commands show the secret once or fail as a conflict.

## Decisions

### Operator key instead of sign-up forms or browser sessions

- **Problem:** a headless API needs an onboarding path without a password reset flow or server-side browser auth, while auth and people belong to the host.
- **Choice:** `OPERATOR_KEY` in the API environment creates accounts through `account.create` and, with `X-Account`, acts on one account as actor `operator`. There is no account list; the operator uses the account email from its own records. Unset disables the surface, and MCP never accepts it.
- **Keep aligned:** [API auth](../../apps/api/src/auth.ts), [API routes](../../apps/api/src/app.ts), [account.create handler](../../packages/core/src/commands/account-create.ts), [glossary](../glossary.md), [deploy](../deploy.md).

### Keys carry their own scopes

- **Problem:** rights tied to another credential drift when it changes or is revoked, and core should not own people.
- **Choice:** an API key's rights are its stored scopes; `apikey.issue` only narrows the caller's scopes. Key lifecycle lives in the HTTP API only (`apikey.issue`, `apikey.revoke`, `apikey.list`), and MCP exposes none of the `apikeys:write` commands.
- **Keep aligned:** [key authorization](../../packages/core/src/identity.ts), [api key schema](../../packages/core/src/db/schema.ts), [key contracts](../../packages/contracts/src/commands/apikey.ts), [MCP server](../../apps/api/src/mcp.ts).

### One tenant scope for every write

- **Problem:** API, worker and assistant share one DB role; a forgotten filter would cross tenants.
- **Choice:** set `app.account_id` with a local setting inside the command transaction and enforce it with RLS on the app role.
- **Keep aligned:** [scope helper](../../packages/core/src/db/scope.ts), [schema](../../packages/core/src/db/schema.ts), [baseline migration](../../packages/core/drizzle/), [command pipeline](../../packages/core/src/pipeline.ts).

### Idempotency in the command context

- **Problem:** clients and providers retry the same request; a retry that creates a second row corrupts dedup.
- **Choice:** carry the key in `CommandContext` and store the result per Account and key; a key used on another command is a conflict; replay only within 24 hours, overwrite older rows. The API takes `Idempotency-Key`; MCP derives the key server-side from key id, JSON-RPC id, tool and canonical args.
- **Keep aligned:** [API middleware](../../apps/api/src/app.ts), [MCP server](../../apps/api/src/mcp.ts), [pipeline](../../packages/core/src/pipeline.ts), [idempotency table](../../packages/core/src/db/schema.ts).
