# Temari

Temari is a headless CRM brain for real estate in Mexico and Spain. An AI assistant works each lead: it answers, qualifies, books visits and hands the lead to a person. The host app owns every channel, so Temari never sends a message itself. Pre-release: schema and API changes can break, and the database is disposable.

## The whole system

A host app calls Temari through the API or MCP. Temari saves each change and its event in Postgres in one transaction, and a worker sends the events out and runs the assistant. In: commands and MCP calls. Out: signed webhook events. Details: [architecture](docs/architecture.md).

```mermaid
flowchart LR
  Host["Host app"] -->|"commands and MCP calls"| API["API and MCP"]
  API --> Core["Core commands"]
  Core -->|"data and events, one transaction"| DB["Postgres with outbox"]
  Worker["Worker"] -->|"claims events"| DB
  Worker -->|"assistant commands"| Core
  Worker -->|"signed webhooks"| Host
```

## One message, there and back

A lead message goes in with `message.receive`, and the reply comes out as a delivery request. The host sends it and reports back. For chat, the worker waits so a burst of short messages gets one answer. Temari only queues the reply. Details: [conversations](docs/domains/conversations.md), [host API](docs/host-api.md).

```mermaid
sequenceDiagram
  participant Lead
  participant Host
  participant Temari
  participant Worker
  Lead->>Host: writes on the host's channel
  Host->>Temari: message.receive
  Temari->>Worker: message received event
  Worker->>Temari: reply queued
  Temari->>Host: delivery requested
  Host->>Lead: sends the reply
  Host->>Temari: message.delivery
```

## How the AI answers

The model writes first, with tools, and its ready reply waits. Chat holds it until 5 seconds after the newest message, and a newer message starts the answer again. Code then checks claims and prices before the reply is queued. The model can also ask for a handoff itself. Details: [assistant](docs/domains/assistant.md), [tools](docs/domains/assistant-tools.md), [guards](docs/domains/assistant-guards.md).

```mermaid
flowchart LR
  A["Lead message"] --> B["Read context"]
  B --> C["Model writes with tools"]
  C --> D["Chat hold, up to 5 seconds"]
  D --> E{"Claims and prices backed?"}
  E -->|"yes"| F["Reply queued"]
  E -->|"no"| G["Handoff to a person"]
```

## AI or human

A lead is with the assistant (`active`), with a person (`handoff`), or opted out. Only `lead.opt_in` leaves `opted_out`. A STOP or BAJA word first opens an opt-out request. A value `paused` exists in the database, but no command sets it. Details: [handoff](docs/domains/assistant-handoff.md), [state table](docs/model.md#22-assistant-state-and-opt-out).

```mermaid
stateDiagram-v2
  [*] --> active
  active --> handoff : handed to a person
  handoff --> active : given back
  active --> opted_out : opt out
  handoff --> opted_out : opt out
  opted_out --> active : opt in
```

## The lead's path

A lead starts as `new`. New, contacted and appointment can each go to trash or discarded, and those return to new when reopened. The first sent, delivered or read receipt moves a new lead to `contacted`. Details: [leads](docs/domains/leads.md).

```mermaid
flowchart LR
  New["new"] --> Contacted["contacted"]
  Contacted --> Appointment["appointment"]
  New --> Appointment
  Any["Any of these stages"] --> Closed["trash or discarded"]
  Closed -->|"reopened"| New
```

## Messages that start by themselves

The assistant can write first, with no message from the lead. These timers run in the outbox.

```mermaid
flowchart LR
  First["Lead ingested: first contact"]
  Booked["Visit booked"] --> Remind["Reminders 24 h and 2 h before"]
  NoShow["Visit ends as no show"] --> Rebook["Rebook message"]
  Silent["Lead silent after a message"] --> Follow["Follow-ups, then handoff"]
  Handoff["Handed to a person"] --> Check["Check after one hour, host is told if nobody answered"]
```

First contact needs the account setting `auto` or the lead's `first_contact: true`; CSV leads never start one. Quiet hours hold proactive messages only. Follow-up timing comes from the agent's preset (`standard`, `gentle` or `off`). Details: [assistant schedule](docs/domains/assistant-schedule.md).

## Replies, edits, reactions and deletes

A reaction or a delete never causes a reply. An edit goes to the edit gate, which picks nothing, save a fact, or reply. Details: [host API](docs/host-api.md), [conversations](docs/domains/conversations.md).

```mermaid
flowchart TD
  Event["Lead event on the host"] --> Kind{"What kind?"}
  Kind -->|"new text"| Reply["Reply run"]
  Kind -->|"new voice note or photo"| Read["Read to text if its slot is set"]
  Read --> Reply
  Kind -->|"edit of an answered message"| Gate["Edit gate decides"]
  Gate -->|"reply"| Reply
  Gate -->|"nothing or save a fact"| Quiet["No reply"]
  Kind -->|"edit of an unanswered message"| Pending["Pending reply reads new text"]
  Kind -->|"reaction or delete"| Quiet
```

## Homes and leads come in

Homes and leads arrive through the API, or through a CSV file that must pass a test before it loads. Each CSV row is stored raw before mapping, so a mapping bug cannot lose data. Details: [ingestion](docs/domains/ingestion.md), [properties](docs/domains/properties.md).

```mermaid
flowchart LR
  API["API calls: property.upsert, lead.ingest"] --> Rows["Homes and leads"]
  CSV["CSV upload"] --> Raw["Raw rows stored"]
  Raw --> Map["Mapping saved"]
  Map --> Test["Test on sample rows"]
  Test --> Load["Worker loads"]
  Load --> Rows
```

## Which setting wins

For each setting, a run reads the lead's own value first, then the pinned agent version, then the account or built-in defaults. A lead's scope only narrows the homes the agent shows. Details: [assistant settings](docs/domains/assistant-settings.md), [settings table](docs/integration.md#settings).

```mermaid
flowchart TD
  A["Run reads a setting"] --> B{"Lead has its own value?"}
  B -->|"yes"| C["Lead value wins"]
  B -->|"no"| D{"Agent version pinned?"}
  D -->|"yes"| E["Agent custom value, then preset"]
  D -->|"no"| F["Built-in defaults"]
  E -->|"null country, zone or calendar"| G["Account default"]
```

## Events out

Each event is saved in the outbox in the same transaction as its change. The worker sends it to every matching subscription and retries failures. Details: [webhooks](docs/domains/webhooks.md), [event fields](apps/worker/src/WEBHOOKS.md).

```mermaid
flowchart LR
  Row["Event in outbox"] --> Claim["Worker claims rows"]
  Claim --> Fan["One delivery per subscription"]
  Fan --> Post["Signed POST to host"]
  Post -->|"2xx"| Done["Done"]
  Post -->|"error"| Retry["Retry with backoff"]
  Retry -->|"try later"| Claim
  Retry -->|"20 attempts"| Failed["Failed, wait for event.retry"]
```

## Run it

You need Node 24, pnpm 12 (`corepack enable`) and Docker.

1. Install: `corepack enable && pnpm install --frozen-lockfile`.
2. Copy `.env.example` to `.env` and set:
   - `POSTGRES_PASSWORD` and `APP_DB_PASSWORD`: fresh values.
   - `SECRETS_KEY`: `openssl rand -base64 32`.
   - `OPERATOR_KEY`: `openssl rand -hex 32`.
3. Run `pnpm dev`. It claims a dev slot N (1 to 5), migrates the dev database and prints the ports: API `31N0`, panel `31N1`, landing `31N2`, Postgres `31N3`.
4. Run `pnpm seed mx-broker`. It prints the account email and API key. Set `LLM_PROVIDER`, `LLM_APIKEY` and `LLM_MODEL` (and `LLM_BASE_URL` for `openai_compatible`) first to give the seeded account a chat model. Without one, the assistant does not answer.
5. Open the panel at `http://localhost:31N1`: enter the account email at `/cuenta`, use the inbox at `/conversaciones`, and test the assistant at `/chat`.

Optional: `WEBHOOK_ALLOW_PRIVATE=1` (dev only), `MEDIA_ALLOWED_DOMAINS` and `MEDIA_HTTPS_ONLY` (see [deploy](docs/deploy.md)).

| Command | What it does |
| --- | --- |
| `pnpm dev` | Claim a slot and start Postgres, migrations, API, worker, panel and landing. |
| `pnpm down` | Stop the watchers and dev Postgres. Keeps the dev volume. |
| `pnpm seed [scenario]` | List scenarios, or seed the running dev database. |
| `pnpm db:reset [scenario]` | Wipe the dev database, migrate, and seed if a scenario is given. Run it after any schema change. |
| `pnpm test` | Run unit tests. |
| `pnpm typecheck` | Typecheck every package and app. |

Also: `pnpm lint` (oxlint), `pnpm format` (oxfmt), `pnpm check:docs` (fails when a doc is over 200 lines), `pnpm stack` (shows the slot), `pnpm stack release` (frees it and drops its database), `pnpm e2e` (end-to-end suite on API 3100, panel 8080, landing 8081, Postgres 5433), `pnpm worktree <name>` (worktree from main) and `pnpm secrets:reencrypt` (after a `SECRETS_KEY` change).

## Where things live

| Path | What it does | Read |
| --- | --- | --- |
| `packages/contracts` | Zod schemas for commands, queries, events and MCP tools. The public API. | [README](packages/contracts/README.md) |
| `packages/core` | Schema, migrations, commands, queries, outbox and seeds. The one write path. | [README](packages/core/README.md) |
| `packages/adapters` | Edge mapping code, such as CSV mapping. No vendor connectors. | [README](packages/adapters/README.md) |
| `apps/api` | Hono HTTP API, command and query routes, MCP endpoint and OpenAPI. | [README](apps/api/README.md) |
| `apps/worker` | Outbox drain, webhook delivery, assistant runs and evals. | [README](apps/worker/README.md) |
| `apps/panel` | Private Spanish dev helper with no auth. Never expose it. | [README](apps/panel/README.md) |
| `apps/landing` | Public Astro landing page. | [README](apps/landing/README.md) |
| `examples/host` | A runnable local host, with no dependencies. | [README](examples/host/README.md) |

## Docs map

- **Start here:** [vision](docs/vision.md), [architecture](docs/architecture.md), [model](docs/model.md), [glossary](docs/glossary.md), [heuristics](docs/heuristics.md).
- **Connect a host:** [integration](docs/integration.md), [host API](docs/host-api.md), [webhooks](docs/domains/webhooks.md), [event fields](apps/worker/src/WEBHOOKS.md).
- **Assistant:** [assistant](docs/domains/assistant.md), [tools](docs/domains/assistant-tools.md), [guards](docs/domains/assistant-guards.md), [handoff](docs/domains/assistant-handoff.md), [schedule](docs/domains/assistant-schedule.md), [settings](docs/domains/assistant-settings.md), [memory](docs/domains/memory.md), [hints](docs/domains/hints.md), [visits by code](docs/domains/visits-by-code.md).
- **Conversations, funnel and data:** [conversations](docs/domains/conversations.md), [chat page](docs/domains/chat-page.md), [leads](docs/domains/leads.md), [activities](docs/domains/activities.md), [properties](docs/domains/properties.md), [ingestion](docs/domains/ingestion.md), [vocabulary](docs/domains/vocabulary.md), [knowledge](docs/domains/knowledge.md).
- **Accounts, quality and running:** [identity](docs/domains/identity.md), [MCP servers](docs/domains/mcp-servers.md), [usage](docs/domains/usage.md), [testing](docs/testing.md), [seeding](docs/seeding.md), [deploy](docs/deploy.md).
