# Model

How Temari's concepts relate and which state changes are legal. Terms: [glossary](glossary.md). Single-domain rules: [docs/domains/](domains/). This doc owns structure and cross-domain invariants. Everything drawn is built; planned items (phase in [vision](vision.md)) are listed in section 4. Tables live in [schema.ts](../packages/core/src/db/schema.ts), handlers in [commands/](../packages/core/src/commands/), commands and events in [catalog.ts](../packages/contracts/src/catalog.ts). 

## 1. Concept map

Relations and cardinality only. Columns live in the schema. Each diagram covers one area and stays small. A lead ref is not unique, and `lead_external_refs` keeps every source. `lead_merges` maps each merged old id to its survivor (ids only, chains flattened).

### 1.1 People and funnel

```mermaid
erDiagram
  ACCOUNT ||--o{ LEAD : holds
  LEAD ||--o{ LEAD_CONTACT : has
  LEAD ||--o{ LEAD_INQUIRY : receives
  LEAD ||--o{ LEAD_EXTERNAL_REF : identified_by
  LEAD ||--o{ LEAD_MERGE : "old ids merge into"
  LEAD ||--o{ LEAD_INTEREST : records
  LEAD ||--o{ LEAD_LOG : records
  LEAD ||--o{ LEAD_QUESTION : asks
```

### 1.2 Chat and visits

```mermaid
erDiagram
  ACCOUNT ||--o{ ASSISTANT_CONFIG : versions
  ACCOUNT ||--o{ CALENDAR : holds
  LEAD ||--o| CONVERSATION : has
  CONVERSATION ||--o{ MESSAGE : contains
  CONVERSATION ||--o{ CONVERSATION_MEMORY : remembers
  ASSISTANT_CONFIG |o--o{ CONVERSATION : pins
  LEAD |o--o{ ACTIVITY : schedules
  CALENDAR |o--o{ ACTIVITY : books_on
  PROPERTY |o--o{ ACTIVITY : visit_for
```

### 1.3 Intake

```mermaid
erDiagram
  ACCOUNT ||--o{ CONNECTION : owns
  ACCOUNT ||--o{ CSV_FILE : holds
  ACCOUNT ||--o{ CSV_MAPPING : saves
  CONNECTION ||--o{ INBOUND_RECORD : receives
  CSV_FILE ||--o{ INBOUND_RECORD : groups
  LEAD |o--o{ INBOUND_RECORD : "mapped from"
```

Inbound records come from CSV upload only. A row points at its lead once the load creates or updates it.

### 1.4 Homes and settings

```mermaid
erDiagram
  ACCOUNT ||--o{ PROPERTY : holds
  ACCOUNT ||--o{ PROJECT : holds
  ACCOUNT ||--o{ ZONE : holds
  PROJECT ||--o{ PROPERTY : groups
  PROPERTY ||--o{ PROPERTY : parents
  PROPERTY ||--o{ PROPERTY_OPERATION : offers
  PROPERTY ||--o{ PROPERTY_CHARGE : costs
  PROPERTY ||--o{ PROPERTY_SPEC : describes
  PROPERTY ||--o{ PROPERTY_CHANGE : records
```

### 1.5 Account settings

```mermaid
erDiagram
  ACCOUNT ||--o{ API_KEY : issues
  ACCOUNT ||--o{ ACCOUNT_SECRET : stores
  ACCOUNT_SECRET ||--o{ MODEL_SLOT : backs
  ACCOUNT ||--o{ MODEL_SLOT : configures
  ACCOUNT ||--o{ TOKEN_USAGE : tracks
  ACCOUNT ||--o{ ACCOUNT_VOCABULARY : overrides
  ACCOUNT ||--o{ KNOWLEDGE_NOTE : holds
  ACCOUNT ||--o{ AGENT_AVAILABILITY : defines
  CALENDAR |o--o{ AGENT_AVAILABILITY : hours_for
```

### 1.6 Outbox and integrations

```mermaid
erDiagram
  ACCOUNT |o--o{ OUTBOX : queues
  ACCOUNT ||--o{ OUTBOX_LANE : queues
  OUTBOX_LANE ||--o{ OUTBOX : "groups by lane key"
  ACCOUNT ||--o{ IDEMPOTENCY_KEY : scopes
  ACCOUNT ||--o{ WEBHOOK_SUBSCRIPTION : registers
  ACCOUNT ||--o{ MCP_SERVER : registers
```

`OUTBOX.account_id` is empty for platform events. Every other tenant row has `account_id`.

## 2. State machines

Diagrams show the moves. Guards, actors and commands live with each rule: the lead stage table is in [leads](domains/leads.md#stage-transitions), the activity table in [activities](domains/activities.md#status-transitions), and the inbound and CSV tables in [ingestion](domains/ingestion.md#record-and-file-states).

### 2.1 Lead stage

```mermaid
stateDiagram-v2
    [*] --> new
    new --> contacted
    contacted --> appointment
    new --> appointment
    new --> trash
    contacted --> trash
    appointment --> trash
    new --> discarded
    contacted --> discarded
    appointment --> discarded
    trash --> new
    discarded --> new
```

Guards and actors: [leads](domains/leads.md#stage-transitions).

### 2.2 Assistant state and opt-out

| From | To | Command | Actor | Guard |
| --- | --- | --- | --- | --- |
| active | handoff | `lead.handoff` | api_key, operator, assistant | not opted_out, not already handoff |
| active | handoff | `message.reply` or `message.send_email` (human) | api_key, operator | human_reply stop_assistant, not opted_out |
| paused | handoff | `lead.handoff` | api_key, operator, assistant | not opted_out |
| paused, handoff | active | `lead.assistant_resume` | api_key, operator | not opted_out |
| handoff | active | `appointment.outcome` | api_key, operator | no_show |
| active, paused, handoff | opted_out | `lead.opt_out` | api_key, operator, assistant | lead exists |
| opted_out | active | `lead.opt_in` | api_key, operator | reason required |

Guards and actors: [assistant](domains/assistant.md) and [conversations](domains/conversations.md). `lead.opt_in` is the only exit from `opted_out`. `lead.assistant_resume` rejects that state and points to `lead.opt_in`. No command sets `paused` yet; it is a legal CHECK value only.

The opt-out intent is a separate flag, not a state. An inbound stop keyword (`message.receive`, or an edit of an inbound message) sets it. It is a request, not an opt-out: from then on the assistant can only opt the lead out or hand it to a person, and its sends are refused. `lead.opt_out` (api_key, operator or assistant) moves the state to `opted_out`, clears the intent and fails queued sends ([lead-opt-out.ts](../packages/core/src/commands/lead-opt-out.ts)). `lead.opt_out_resolve` (api_key or operator) only clears the intent ([lead-opt-out-resolve.ts](../packages/core/src/commands/lead-opt-out-resolve.ts)). A pending intent and a trashed or discarded lead block assistant sends. Conversation tags, listening, handoff note and typing fields are in [conversations](domains/conversations.md).

A handoff schedules one `lead.handoff_check` an hour later. It emits `temari.lead.handoff_unanswered.v1` only while the lead is still in `handoff` with no person's send, logged call or booked visit since `handed_off_at`. It changes no state ([assistant](domains/assistant.md)). Every handoff also delivers the lead's unanswered open questions once: `lead_questions.handed_off_at` marks them ([leads](domains/leads.md)).

### 2.3 Message status

`message.delivery` moves an outbound row along `queued → sent → delivered → read`. `failed` is reachable from every status and is terminal: no `sent` or `delivered` comes back from it. Any other backward step is refused. A repeat of the current status succeeds with no event and stores the host's ref when the first receipt had none ([message-delivery.ts](../packages/core/src/commands/message-delivery.ts)). `read` emits no event of its own. Logged messages (`message.log`), edits, reactions and deletes never move a status.

### 2.4 Outbox event

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> processing
    processing --> processing
    processing --> done
    processing --> queued
    processing --> failed
    failed --> queued
```

A worker claims a row with `SKIP LOCKED`. A claim older than 5 minutes is taken again. A failed attempt goes back to `queued` with capped backoff until 20 attempts, then to `failed`. `event.retry` (api_key or operator) resets a failed row to `queued` with attempts at 0. Done internal events lose their data ([outbox.ts](../packages/core/src/outbox.ts)). A failed event keeps its envelope until `event.retry`. `lead.purge` deletes the lead's events in any state.

### 2.5 Outbox lane

Closed opens after 5 retryable failures. An open lane waits out its cooldown, then claims one probe. A good probe closes it; a bad or unknown probe reopens it and doubles the cooldown. `lane.resume` (api_key or operator) closes an open or half-open lane.

### 2.6 Other machines

Activity status: [activities](domains/activities.md#status-transitions). Inbound record and CSV file: [ingestion](domains/ingestion.md#record-and-file-states). Deal stage: planned, section 4.

## 3. Cross-domain invariants

| Rule | Why | Enforced in |
| --- | --- | --- |
| Every write is a core command | UI, API, MCP and assistant share one validation and authorization path (D1) | [pipeline.ts](../packages/core/src/pipeline.ts), [catalog.ts](../packages/contracts/src/catalog.ts) |
| Side effects only via outbox in the command transaction | Worker owns delivery; no lost or duplicated work (D2) | [pipeline.ts](../packages/core/src/pipeline.ts), [outbox.ts](../packages/core/src/outbox.ts) |
| Every tenant row has `account_id`, access goes through the scoped helper; RLS is the backstop | A missed scope must still fail closed | [scope.ts](../packages/core/src/db/scope.ts), [schema.ts](../packages/core/src/db/schema.ts) (`pgPolicy`), [security-pre.sql](../packages/core/src/db/security-pre.sql), [security.sql](../packages/core/src/db/security.sql), [architecture](architecture.md) |
| Tables without RLS: `accounts` (the tenant root, no `account_id`), `api_keys` (read before the account is known), `outbox` and `outbox_lanes` (claimed across accounts by the worker) | Each one is read or claimed before, or outside, one account's scope. `connections` has RLS | [schema.ts](../packages/core/src/db/schema.ts) (`accounts`, `apiKeys`, `outbox`, `outboxLanes`) |
| [Lead stage](glossary.md) ≠ [assistant state](glossary.md) (D4) | Funnel progress and automation control change independently | [stage.ts](../packages/core/src/leads/stage.ts), [schema.ts](../packages/core/src/db/schema.ts), [leads](domains/leads.md) |
| Opt-out blocks every send until a caller runs `lead.opt_in`, the only exit from `opted_out` | Legal exposure in MX and ES; renewed consent needs an actor and a reason | [lead-opt-in.ts](../packages/core/src/commands/lead-opt-in.ts) |
| First contact starts only when the account's [first-contact](glossary.md) setting is `auto` or the lead carries `first_contact: true`; `false` blocks it, and opt-out still wins | Proactive contact is an account choice; answering an inbound the lead started is not | [lead.ts](../packages/contracts/src/commands/lead.ts), [triggers.ts](../apps/worker/src/assistant/triggers.ts), [assistant](domains/assistant.md) |
| One per-lead [assistant run](glossary.md) lease keeps one run in flight per lead | A run spans a model call, so a row lock would block its own commands | [lead-assistant-claim.ts](../packages/core/src/commands/lead-assistant-claim.ts), [assistant](domains/assistant.md) |
| One session per lead (`conversations` unique on account and lead) | The whole conversation is one context; a transport must not split one person across threads | [schema.ts](../packages/core/src/db/schema.ts), [conversation.ts](../packages/core/src/conversations/conversation.ts), [conversations](domains/conversations.md) |
| A send is refused for an opted-out lead, and for a trashed or discarded lead or an open opt-out intent when the actor is the assistant | Legal exposure and a runaway loop must fail before a message is stored | [message-reply.ts](../packages/core/src/commands/message-reply.ts), [leads](domains/leads.md) |
| Session memory holds fragments, never chat text or model output | A fragment is what the next run may read; a lead's words stay in the session | [conversation-remember.ts](../packages/core/src/commands/conversation-remember.ts), [memory](domains/memory.md) |
| Raw inbound is stored before mapping | A mapper bug must never lose the payload | [ingestion](domains/ingestion.md) |
| A paused lane loses nothing: rows wait unclaimed | A vendor outage must not burn attempts or hide work | [outbox.ts](../packages/core/src/outbox.ts), [lanes.ts](../apps/worker/src/lanes.ts), [architecture](architecture.md) |

## 4. Planned (not built)

- Phase 1, [Deal](glossary.md): no deal table and no transition config. Target machine: `proposal → legal → win | lost`, where `lost` needs a reason. Commands `deal.create`, `deal.advance`, `deal.win` and `deal.lose` are targets, not handlers.
- Phase 1, [Owner](glossary.md): no owner table and no property foreign key. Target: an owner owns properties.
- Phase 1, lead assignment: no assignee field or command on a lead.
- Phase 1, activities: no `deal_id`; the CHECK allows `notification`, but no command writes it. `done` outside appointments comes only from `call.log`.
- Phase 1, per-account declarative mapping (JSONata): adapters map in code today.
- No transports ship. The host owns every channel and service and delivers `temari.message.delivery_requested.v1` itself. `channel`, `service` and `meta` are only tags ([channel](glossary.md)).
- Geocoding: planned, not built. Temari stores the place names the host sends.
- Long-term memory across sessions: designed in [memory](domains/memory.md), no table and no command.
- Send rate limits: the daily reply budget is in the worker, not a send policy.
- `assistant.ask`: no read-only query command, phase not set.
- Soft delete on commercial rows: webhook subscriptions have `deleted_at`; inventory rows do not.
