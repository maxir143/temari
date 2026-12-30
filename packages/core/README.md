# Core

The write path and the rules of Temari. Every write runs here as a command, so the UI, API, MCP and assistant share one validation and authorization path.

## One command, in order

The caller sends a name and an input. The pipeline runs these steps in order:

```mermaid
sequenceDiagram
  participant Caller
  participant Pipeline
  participant Handler
  participant Outbox
  Caller->>Pipeline: command name and input
  Pipeline->>Pipeline: parse input and authorize
  Pipeline->>Handler: run in one transaction
  Handler-->>Pipeline: output and events
  Pipeline->>Outbox: insert events
  Pipeline-->>Caller: output
```

1. Parse the input with the zod schema from [contracts](../contracts/README.md). A bad input is `invalid_input`.
2. Authorize: the actor needs the scope or actor type in `COMMAND_ACCESS` ([identity.ts](src/identity.ts)).
3. Idempotency: a repeated key replays the stored result. A key used on another command is a conflict. For `api_key` and `operator`, a key with another body is a conflict too.
4. Open one transaction with `app.account_id` set ([scope.ts](src/db/scope.ts)). The handler returns output, events and an optional failure.
5. Each event becomes an outbox row in the same transaction ([outbox.ts](src/outbox.ts)). A handler may return `fail` instead: its writes commit, but no events or idempotency row are stored, and the failure is thrown after the commit.
6. A unique-key race, a foreign-key race on a merged lead or a lead that moved to its survivor replays the command once.

Rules per domain live in [docs/domains](../../docs/domains/). The state and table rules are in [model](../../docs/model.md).

## Files

| Path | Holds |
| --- | --- |
| `src/pipeline.ts` | the command runner and the idempotency rules |
| `src/identity.ts` | `COMMAND_ACCESS`, `QUERY_ACCESS` and the API key checks |
| `src/outbox.ts` | event rows, claim, done and fail for the worker |
| `src/db/schema.ts` | tables; `src/db/scope.ts` the tenant scope helper |
| `src/commands/` | one handler file per command |
| `src/queries/` | read handlers, no writes |
| `src/leads/stage.ts` | the one guarded lead stage table and function |
| `src/testing.ts` | a PGlite database for tests (`@temari/core/testing`) |

## Test

`pnpm --filter @temari/core test` runs the unit tests. `pnpm --filter @temari/core typecheck` checks the types. A handler without an entry in the catalog fails the typecheck.

## Links

- Architecture and decisions: [architecture](../../docs/architecture.md), [model](../../docs/model.md).
- Domain rules: [leads](../../docs/domains/leads.md), [identity](../../docs/domains/identity.md), [ingestion](../../docs/domains/ingestion.md).
- Root: [README](../../README.md).
