# Temari

Temari is a headless real-estate CRM for Mexico and Spain. Its core is an AI lead assistant that works leads and hands off to a human. A host app plugs in through the API, MCP and signed webhooks, and the host owns every channel. Temari is pre-release: schema and API changes are breaking and the database is disposable.

## Quick start

Prerequisites: Node 24, pnpm 12 (via `corepack enable`) and Docker (the stack and reset scripts use `docker compose`).

```sh
corepack enable && pnpm install --frozen-lockfile
cp .env.example .env
```

Fill these variables in `.env`:

- `POSTGRES_PASSWORD`, `APP_DB_PASSWORD` — fresh local values.
- `SECRETS_KEY` — `openssl rand -base64 32`.
- `OPERATOR_KEY` — `openssl rand -hex 32`.
- `WEBHOOK_ALLOW_PRIVATE=1` — optional, allows local http and private webhook or MCP server URLs.
- `MEDIA_ALLOWED_DOMAINS`, `MEDIA_HTTPS_ONLY` — optional, limit which hosts and schemes the worker fetches lead voice notes and photos from; see [deploy](docs/deploy.md#lead-media-links).

Then start and seed a dev slot:

```sh
pnpm dev
pnpm seed mx-broker
```

`pnpm dev` claims a dev slot N (1–5) and prints its ports: API `31N0`, panel `31N1`, landing `31N2`, Postgres `31N3`. It migrates the dev DB on startup. Run `pnpm seed` with no name to list scenarios; seeding prints the account email and API key.

Open the panel at `http://localhost:31N1`, enter the account email at `/cuenta`, and use the inbox at `/conversaciones`. To chat with the assistant, open `/chat` (Chat de prueba) and write as the lead. The assistant answers only when the account has a chat model: `pnpm seed` binds one from `LLM_PROVIDER`, `LLM_APIKEY` and `LLM_MODEL`, plus `LLM_BASE_URL` when `LLM_PROVIDER=openai_compatible`. These `LLM_*` variables are read only by `pnpm seed` and `pnpm db:reset <scenario>`.

Stop everything with `pnpm down`. Run `pnpm db:reset <scenario>` after any schema change or to wipe and reseed.

## Daily commands

| Command | What it does |
| --- | --- |
| `pnpm dev` | Claim a slot, start Postgres and migrate, start API, worker, panel and landing watchers. |
| `pnpm down` | Stop the watchers, dev Postgres and e2e stack (dev volume kept). |
| `pnpm seed [scenario]` | List scenarios or seed the running dev DB. |
| `pnpm db:reset [scenario]` | Wipe the dev DB, migrate, and seed the scenario if given. |
| `pnpm stack` | Show the slot, ports and health. |
| `pnpm stack release` | Free the slot and drop its DB. |
| `pnpm test` | Run unit tests. |
| `pnpm typecheck` | Run typecheck across packages and apps. |
| `pnpm e2e` | Run the local end-to-end suite (ports 3100/8080/8081, Postgres 5433). |
| `pnpm worktree <name>` | Create a new worktree on a branch from main, with untracked files copied. |
| `pnpm secrets:reencrypt` | Rewrite stored ciphertexts under `SECRETS_KEY` after rotation. |

## Repo map

| Path | What lives there |
| --- | --- |
| `packages/contracts` | Zod schemas for commands, queries, events and MCP tools: the public API. |
| `packages/core` | Drizzle schema, migrations, commands, queries, outbox and seeding. |
| `packages/adapters` | Edge mapping code such as CSV mapping; no transports or vendor connectors. |
| `apps/api` | Hono HTTP API, command and query routes, MCP endpoint and OpenAPI. |
| `apps/worker` | Outbox drainer, signed webhook delivery and assistant triggers; scheduled steps are delayed outbox events. |
| `apps/panel` | Private dev helper SPA in Spanish, with no auth; never expose it. |
| `apps/landing` | Public Astro landing page. |

## How the agent works

```mermaid
flowchart LR
  A[event] --> B[trigger] --> C[lease] --> D[context] --> E[prompt] --> F[tools] --> G[claim check] --> H[reply] --> I[outbox] --> J[host]
```

- **Triggers and schedules** — `message.received` answers, `lead.ingested` may start first contact, booked or moved appointments schedule reminders and a no-show rebooks, and `assistant.due` runs delayed steps. Proactive sends wait for the end of their quiet-hours window when one is set, and follow-up chains end in a handoff. Code lives in `apps/worker/src/assistant/triggers.ts`, `packages/core/src/assistant/next-sendable.ts` and `packages/core/src/commands/assistant-schedule.ts`; see [docs/domains/assistant.md](docs/domains/assistant.md).
- **Context and memory** — the run reads the lead, host context, anchored property brief, pinned knobs, stored thread, upcoming visits, calls and memory fragments; the lead data, brief, host context, visits, calls and memory render as data in `<lead_data>`, the stored thread travels as messages and pinned knobs shape the system prompt. After every turn compaction appends durable facts with `conversation.remember`. Code lives in `packages/core/src/assistant/context.ts`, `apps/worker/src/assistant/prompts.ts` and `apps/worker/src/assistant/memory.ts`; see [docs/domains/memory.md](docs/domains/memory.md).
- **Playbooks and knobs** — closed knobs live in assistant config versions grouped by playbook slug; a new conversation pins an active version round-robin, and a cutover hides older history from the model. Pace, scheduling, offers and follow-up presets are constants in contracts. Code lives in `packages/core/src/assistant/knobs.ts`, `packages/core/src/conversations/conversation.ts` and `packages/contracts/src/commands/assistant-config.ts`; see [docs/domains/assistant.md](docs/domains/assistant.md).
- **Tools** — the model finds free slots, reads inventory, knowledge, vocabulary and messages, shares property media, and writes through the same commands as any actor (`qualify`, `book_appointment`, `reschedule_appointment`, `cancel_appointment`, `handoff`, `opt_out`, `discard`, `send_email`, `tag_conversation`), with host MCP tools added as untrusted data. Code lives in `apps/worker/src/assistant/run.ts`, `visits.ts`, `thread.ts` and `host-mcp.ts`; see [docs/domains/assistant.md](docs/domains/assistant.md).
- **Code guards** — the model cannot write state except through commands with assistant scopes, cannot use `force`, cannot see private addresses, coordinates or host metadata, and loses tools its goal, offer scope, pending opt-out or listening run exclude. The run caps steps and the turn budget, checks claims against successful tool results, and drops an unbacked reply to hand off; confirmations come from code. Code lives in `packages/core/src/commands/`, `packages/core/src/queries/property-brief.ts`, `apps/worker/src/assistant/run.ts` and `claims.ts`; see [docs/domains/assistant.md](docs/domains/assistant.md).
- **Handoff and listening** — `lead.handoff` hands the lead to a human and copies `after_handoff` into `conversations.listening`. A listening run reads the chat, moves or cancels a visit and alerts the human with a note; the lead only gets a fixed code-written text when a visit moves or is cancelled (`Visita reagendada: <slot>.` or `Visita cancelada: <slot>.`), and the model's own words are discarded. Code lives in `packages/core/src/commands/lead-handoff.ts`, `conversation-listen-set.ts` and `apps/worker/src/assistant/listen.ts`; see [docs/domains/assistant.md](docs/domains/assistant.md).
- **Channels and delivery** — a reply stores `queued` and emits a delivery request for the host; `message.delivery` advances the state, and a `sent`, `delivered` or `read` receipt moves a new lead to `contacted`. The worker drains the outbox in parallel, retries with backoff, keeps a circuit breaker per lane and signs webhook posts with HMAC. Code lives in `packages/core/src/commands/message-reply.ts`, `message-delivery.ts`, `packages/core/src/outbox.ts` and `apps/worker/src/subscribers.ts`, `webhooks.ts`, `lanes.ts`; see [docs/domains/conversations.md](docs/domains/conversations.md) and [docs/domains/webhooks.md](docs/domains/webhooks.md).
- **Model slots** — an account stores its own encrypted provider key and binds a slot (`chat`, `images`, `audio`, `transcripts`) to a model id; only `chat` has a consumer today. The worker resolves the slot per run and skips a run when none is configured. Code lives in `packages/core/src/assistant/secrets.ts`, `packages/core/src/commands/model-slot-set.ts`, `packages/core/src/secrets.ts` and `apps/worker/src/assistant/model.ts`; see [docs/domains/assistant.md](docs/domains/assistant.md).
- **Evals and tracing** — prompts are versioned in code, golden conversations run against a mock model in CI, and live evals are opt-in (`EVAL_LIVE=1`, `ASSISTANT_MODEL` and `EVAL_BYOK_API_KEY`). Daily per-account token totals are recorded and Langfuse tracing is optional. Code lives in `apps/worker/src/assistant/prompts.ts`, `evals/`, `shared.ts` and `apps/worker/src/telemetry.ts`; see [apps/worker/src/assistant/evals/README.md](apps/worker/src/assistant/evals/README.md).

## Plug in a host

Commands share one route and headers; `Idempotency-Key` is optional and dedupes retries:

```http
POST /v1/commands/<name>
Authorization: Bearer tmr_...
Content-Type: application/json
Idempotency-Key: <retry key>
```

The bodies below are minimal. `lead_id` in `message.receive` and `message_id` in `message.delivery` are the values returned by the earlier call or event.

`property.upsert` — inventory with place names and media links:

```json
{
  "ref_source": "host",
  "ref_id": "prop-3b",
  "kind": "unit",
  "name": "Departamento Polanco 3B",
  "active": true,
  "location": {
    "state": "Ciudad de México",
    "city": "Ciudad de México",
    "neighborhood": "Polanco"
  },
  "media": [
    {
      "type": "video",
      "url": "https://cdn.example.com/polanco-3b.mp4",
      "text": "Recorrido del departamento"
    }
  ]
}
```

`lead.ingest` — a lead inquiry, anchored to the property by host ref:

```json
{
  "ref_source": "host",
  "ref_id": "lead-1042",
  "name": "Laura Martínez",
  "contacts": [{ "kind": "phone", "value": "+525512345678" }],
  "source": "whatsapp",
  "property": { "ref_source": "host", "ref_id": "prop-3b" },
  "context": "Pregunta por el departamento de Polanco del anuncio."
}
```

`message.receive` — an inbound message on the host's channel:

```json
{
  "lead_id": "0197e3a1-2b3c-7d4e-8f5a-6b7c8d9e0f11",
  "channel": "chat",
  "service": "whatsapp",
  "body": "Hola, ¿sigue disponible el departamento de Polanco?",
  "ref_source": "host",
  "ref_id": "msg-5501",
  "lead_address": "+525512345678",
  "transport_ref": "wamid.HBgLNTI1NTEyMzQ1Njc4"
}
```

`message.typing` — optional signal that the lead is typing or recording. Some channels cannot report it, so omit it when yours cannot; a signal lasts 10 seconds, so repeat it while the lead writes and send `stopped` when they stop, but never before `message.receive` when the lead sends a message: the new inbound clears the signal itself, and `stopped` first would release a held reply:

```json
{
  "lead_id": "0197e3a1-2b3c-7d4e-8f5a-6b7c8d9e0f11",
  "state": "typing"
}
```

`message.delivery` — the host's receipt for an outbound message:

```json
{
  "message_id": "0197e3a1-2b3c-7d4e-8f5a-6b7c8d9e0f12",
  "status": "sent"
}
```

`message.delivery` takes `sent`, `delivered` (the lead received it), `read` or `failed`; each channel reports what it can, email included. Send the provider's id as `ref_id` here so a quote of our message can be linked. `message.receive` and `message.log` take `reply_to` for the message an inbound answers; `message.edit` and `message.react` record edits and the full current emoji list. A reaction never starts a reply. An edit of a message not answered yet is answered with its new text; an edit of an answered message is checked by a small decision, which may save data, answer, or do nothing. `message.delete` marks a message deleted and keeps its text, with no reply; `lead.purge` is the real erase.

`message.react` — the lead's full current emoji list on a stored message; an empty list removes it:

```json
{
  "ref_source": "host",
  "ref_id": "msg-5501",
  "emojis": ["👍"]
}
```

A human reply (`message.reply` or `message.send_email` by an `api_key` or `operator`) stops the assistant for an active lead by default: the lead moves to `handoff` and `temari.lead.handed_off.v1` goes out with reason `human replied`. The account's `human_reply` setting (`stop_assistant` default, `require_stop`) can instead refuse the send with `assistant_active` until a human stops the assistant first. Call `lead.assistant_resume` to give the lead back to the assistant; an unanswered newest inbound gets one reply. `message.log`, `message.delivery` and `message.receive` never stop it.

Events the host receives:

- `temari.message.delivery_requested.v1` — the host sends `body` and `attachments` on `channel` and `service` (nullable) to `address` and `transport_ref`, picks its template from `category`, and reports with `message.delivery` (which emits `temari.message.sent.v1` or `temari.message.failed.v1`).
- `temari.message.edited.v1` — a stored message's text changed: `message_id`, the new `version`, `direction`, `logged` and its `ref_source` and `ref_id`; no text, so read the versions with `lead.messages`.
- `temari.message.withheld.v1` — the send window closed, so nothing was stored; the host may deliver `body` and `attachments` itself on `channel` and `service` using `category`, or ignore it.
- `temari.lead.handed_off.v1` — a human now owns the lead; nullable `note` explains the handoff, and `repeat: true` marks a second assistant handoff with a note or a listening alert on a lead already in handoff with no new handoff message sent.
- `temari.appointment.booked.v1` — a visit or busy time was recorded; the host mirrors it in its calendar (`lead_id` and `property_id` are nullable; busy time has a null `lead_id` and may carry a property).
- `temari.appointment.updated.v1` — a visit or busy time changed; the host updates its calendar from `starts_at`, `ends_at` and `previous_starts_at` (`lead_id` and `property_id` nullable).
- `temari.appointment.cancelled.v1` — a visit or busy time was cancelled; the host removes it from its calendar.
- `temari.appointment.completed.v1` — a visit ended with outcome `held` or `no_show`; the host records the outcome (`lead_id` present, `property_id` nullable).

Host duties:

- The host owns the channel: it delivers every `delivery_requested` message and reports receipts through `message.delivery`; Temari never calls a vendor.
- The host holds the legal basis (consent) before calling Temari; Temari stores no consent, and an opt-out is only a send rule.
- The host owns the media files and serves the HTTPS URLs it sends; Temari stores the link and never fetches it.
- The host owns its calendar: `appointment.book` accepts `force: true` (api_key and operator only) to record a visit the host already agreed outside availability, capacity, notice, past-time and one-visit-per-lead checks; a booking with no lead is busy time and also needs `force`.
- Webhook signatures follow Standard Webhooks; see [apps/worker/src/WEBHOOKS.md](apps/worker/src/WEBHOOKS.md).
- A runnable local example host (Node 24, no dependencies) lives in [examples/host](examples/host/README.md).

## Docs map

| Question | Doc |
| --- | --- |
| What is Temari, who is it for, what are the phases and legal ground rules? | [docs/vision.md](docs/vision.md) |
| How is the system shaped, and how does a command or event flow? | [docs/architecture.md](docs/architecture.md) |
| What entities, state machines and invariants exist? | [docs/model.md](docs/model.md) |
| What does a term mean? | [docs/glossary.md](docs/glossary.md) |
| How does the assistant behave? | [docs/domains/assistant.md](docs/domains/assistant.md) |
| How do I self-host Temari? | [docs/deploy.md](docs/deploy.md) |
| How do seeds, scenarios and factories work? | [docs/seeding.md](docs/seeding.md) |
| What are the test rules and anti-patterns? | [docs/testing.md](docs/testing.md) |
| Which recurring rules should I follow? | [docs/heuristics.md](docs/heuristics.md) |
