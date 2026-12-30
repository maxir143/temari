# API

The API is the HTTP and MCP front door. It checks the caller, turns each request into one core command or query, and returns the result with the IDs it touched.

The sequence answers one question: what happens to one command request.

```mermaid
sequenceDiagram
  participant Client
  participant API
  participant Core
  Client->>API: POST /v1/commands/name (Bearer key)
  API->>API: check key and scope, parse input
  API->>Core: executeCommand in one transaction
  Core-->>API: result and touched IDs
  API-->>Client: JSON result or error
```

## In and out

- **In:** HTTP requests with `Authorization: Bearer <key>`. The key is the operator key (`OPERATOR_KEY`) or an account API key (`tmr_...`). The operator adds `X-Account` to act for one account. Optional `Idempotency-Key` header on commands.
- **Out:** JSON. Errors use `{ "error": "<code>" }` with a status such as 400 `invalid_input`, 403 `forbidden`, 409 `idempotency_conflict`, 413 `payload_too_large`.
- **Limits:** JSON bodies up to 1 MB. CSV upload and MCP requests up to 6 MB. Metadata up to 16 KB.

## Routes

| Route | Use |
| --- | --- |
| `POST /v1/commands/<name>` | one route per contract command |
| `POST /v1/queries/<name>` | one route per query |
| `/v1/mcp` | MCP endpoint; its tools come from the same commands and queries |
| `GET /health` | DB check: 200 when it answers, 503 when not; `Cache-Control: no-store` |
| `GET /openapi.json` | OpenAPI document generated from `contracts` |

System commands are never served over HTTP. The MCP endpoint omits key-management commands, so a key secret never enters a model session.

## Main files

| File | Role |
| --- | --- |
| `src/server.ts` | boot: env checks (`DATABASE_URL`, `SECRETS_KEY`), listen on `PORT` (default `3100`) |
| `src/app.ts` | routes, body limits, request log and metrics, error mapping |
| `src/auth.ts` | bearer token read and constant-time operator key check |
| `src/mcp.ts` | MCP tools, the API-only guide and resources |
| `src/app.test.ts`, `src/mcp.test.ts`, `src/queries.test.ts` | route and tool tests |

## Run and test

```sh
pnpm dev                                  # from the repository root: API on the slot's port
pnpm --filter @temari/api test
pnpm --filter @temari/api typecheck
```

Bootstrap an account and keys over HTTP: [docs/deploy.md](../../docs/deploy.md#headless-bootstrap). Calling the API as a host: [docs/integration.md](../../docs/integration.md). The MCP rules: [docs/architecture.md](../../docs/architecture.md) (D9) and [docs/domains/mcp-servers.md](../../docs/domains/mcp-servers.md).

Root setup and gates: [README.md](../../README.md).
