# Panel

The panel is a private dev helper: a Spanish React console for the lead inbox, the test chat, imports, inventory and settings. It has no login and must never be exposed. Every action goes through the public API.

The diagram answers one question: how the panel reaches the API, and who holds the key.

```mermaid
flowchart LR
  browser["Browser: sends X-Account only"]
  proxy["Vite dev proxy or panel nginx"]
  api["API"]
  browser -->|"/v1 requests"| proxy
  proxy -->|"adds the operator key"| api
```

## In and out

- **In:** the account email typed on `/cuenta`, sent as `X-Account`. Clicks and forms on each page.
- **Out:** commands and queries on `/v1`. The panel never reads the DB and never calls the worker. Its code never holds a key: the proxy adds `OPERATOR_KEY`, and the browser never sees it.

## Main files

| File | Role |
| --- | --- |
| `src/App.tsx` | the route table |
| `src/pages/` | one file per page (inbox, lead, chat, imports, inventory, settings) |
| `src/features/` | the UI of each area: inbox, inventory, import, settings |
| `src/lib/api.ts` | the one request helper for commands and queries |
| `vite.config.ts` | dev proxy; it refuses to start without `OPERATOR_KEY` |
| `e2e/` | the browser flows; see [e2e/README.md](e2e/README.md) |

Routes are listed in [PRODUCT.md](PRODUCT.md). Page names and layout rules are in [DESIGN.md](DESIGN.md).

## Run and test

```sh
pnpm dev                                  # from the repository root: panel on the slot's port
pnpm --filter @temari/panel typecheck
pnpm e2e                                  # browser flows against a real stack
```

The panel has no unit tests. React components are not unit tested here ([docs/testing.md](../../docs/testing.md)). Its behavior is checked by the e2e flows.

## Rules

- The panel is a client of the public API. Anything it does, an API key can do too (D1, and the decoupling rule in [docs/architecture.md](../../docs/architecture.md)).
- Keep it on localhost or a private network. The proxy adds the operator key, so a public panel is an open operator API ([docs/deploy.md](../../docs/deploy.md)).

Root setup and gates: [README.md](../../README.md).
