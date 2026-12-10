# Model
## 1. Legend
How Temari's concepts relate and which state changes are legal. Terms: [glossary](glossary.md). Single-domain rules: [docs/domains/](domains/). This doc owns structure and cross-domain invariants. Solid = built: tables in [schema.ts](../packages/core/src/db/schema.ts), handlers in [commands/](../packages/core/src/commands/), commands in [catalog.ts](../packages/contracts/src/catalog.ts); dashed = planned with phase from [vision](vision.md). Phase 1: [Deal](glossary.md), deal stage, [Owner](glossary.md), lead assignment, MCP, per-account declarative mapping, activity on a deal, activity `call`/`notification` kinds; `paused` is a built state with no command setting it, and activity `done`, `assistant.ask`, quiet hours, send rate limits, commercial soft delete and Telegram are planned (§5). Mermaid ER entities cannot be dashed: planned entities carry `(planned P1)` in the relationship label and are listed in §5; single-domain rules are linked, never copied here.

## 2. Concept map
Relations and cardinality only; columns live in the schema. [Deal](glossary.md) and [Owner](glossary.md) are target shapes, not tables.

```mermaid
erDiagram
  ACCOUNT["Account"]
  USER["User"]
  MEMBERSHIP["Membership"]
  API_KEY["API key"]
  LEAD["Lead"]
  LEAD_CONTACT["Lead contact"]
  LEAD_INQUIRY["Lead inquiry"]
  CONVERSATION["Conversation (session)"]
  SESSION_MEMORY["Session memory"]
  MESSAGE["Message"]
  CONNECTION["Connection"]
  INBOUND_RECORD["Inbound record"]
  CSV_MAPPING["CSV mapping"]
  ACTIVITY["Activity"]
  AVAILABILITY["Availability"]
  PROPERTY["Property"]
  PROJECT["Project"]
  PROPERTY_OPERATION["Property operation"]
  PROPERTY_SPEC["Spec / Amenity"]
  EXTERNAL_REF["External ref"]
  WEBHOOK_SUBSCRIPTION["Webhook subscription"]
  ACCOUNT_SECRET["Account secret"]
  MODEL_SLOT["Model slot"]
  MODEL_CALL["Model call"]
  OUTBOX_EVENT["Outbox event"]
  OUTBOX_LANE["Outbox lane"]
  QUARANTINED_INBOUND["Quarantined inbound (platform, no account)"]
  DEAL["Deal"]
  OWNER["Owner"]

  ACCOUNT ||--o{ MEMBERSHIP : has
  USER ||--o{ MEMBERSHIP : joins
  ACCOUNT ||--o{ API_KEY : issues
  USER ||--o{ API_KEY : creates
  ACCOUNT ||--o{ AVAILABILITY : defines
  USER ||--o{ AVAILABILITY : works
  ACCOUNT ||--o{ LEAD : holds
  LEAD ||--o{ LEAD_CONTACT : has
  LEAD ||--o{ LEAD_INQUIRY : receives
  ACCOUNT ||--o{ CONNECTION : owns
  CONNECTION |o--o{ CONVERSATION : "carries (transport)"
  LEAD ||--o| CONVERSATION : has
  CONVERSATION ||--o{ MESSAGE : contains
  CONVERSATION ||--o{ SESSION_MEMORY : remembers
  CONNECTION ||--o{ INBOUND_RECORD : receives
  ACCOUNT ||--o{ CSV_MAPPING : saves
  LEAD |o--o{ INBOUND_RECORD : "mapped from"
  LEAD ||--o{ ACTIVITY : schedules
  USER |o--o{ ACTIVITY : assigned
  ACCOUNT ||--o{ PROPERTY : holds
  PROJECT ||--o{ PROPERTY : groups
  PROPERTY ||--o{ PROPERTY : parents
  PROPERTY ||--o{ PROPERTY_OPERATION : offers
  PROPERTY ||--o{ PROPERTY_SPEC : describes
  PROPERTY ||--o{ EXTERNAL_REF : identified_by
  ACCOUNT ||--o{ WEBHOOK_SUBSCRIPTION : registers
  ACCOUNT ||--o{ ACCOUNT_SECRET : stores
  ACCOUNT_SECRET ||--o{ MODEL_SLOT : backs
  ACCOUNT ||--o{ MODEL_SLOT : configures
  ACCOUNT ||--o{ MODEL_CALL : logs
  LEAD |o--o{ MODEL_CALL : attributed_to
  ACCOUNT |o--o{ OUTBOX_EVENT : queues
  ACCOUNT ||--o{ OUTBOX_LANE : queues
  OUTBOX_LANE ||--o{ OUTBOX_EVENT : groups
  LEAD ||--o{ DEAL : "wins (planned P1)"
  PROPERTY ||--o{ DEAL : "offered in (planned P1)"
  OWNER ||--o{ PROPERTY : "owns (planned P1)"
```

## 3. State machines
Every built edge is `command · actor · guard`. Actors follow the handler's `ACTOR_TYPES` or the command's caller; planned edges have no handler yet. Built states use the solid default; planned states use the `planned` dashed class.

### 3.1 Lead stage — [leads](domains/leads.md)
```mermaid
stateDiagram-v2
    [*] --> new : lead.ingest · user|api_key|system · valid contact
    new --> contacted : message.reply · user|api_key|assistant · first delivered reply, not opted out
    contacted --> appointment : appointment.book · user|api_key|assistant · assistant active if automated, slot free
    new --> appointment : appointment.book · user|api_key|assistant · assistant active if automated, slot free
    contacted --> appointment : appointment.book · user|api_key|assistant · assistant active if automated, slot free
    new --> trash : lead.trash · user|api_key · reason required
    contacted --> trash : lead.trash · user|api_key · reason required
    appointment --> trash : lead.trash · user|api_key · reason required
    trash --> new : lead.reopen · user|api_key · stage was trash
```
`new --> contacted` is written by the first delivered reply (`message.reply`), because nothing else proves the lead was reached ([stage.ts](../packages/core/src/leads/stage.ts), [message-reply.ts](../packages/core/src/commands/message-reply.ts)). Booking on `trash` is refused — reopen first ([appointment-book.ts](../packages/core/src/commands/appointment-book.ts)).

### 3.2 Assistant state and opt-out intent — [assistant](domains/assistant.md), [conversations](domains/conversations.md)
```mermaid
stateDiagram-v2
    active --> handoff : lead.handoff · user|api_key|assistant · not opted_out, not already handoff
    paused --> handoff : lead.handoff · user|api_key|assistant · not opted_out
    paused --> active : lead.assistant_resume · user|api_key · not opted_out
    handoff --> active : lead.assistant_resume · user|api_key · not opted_out
    active --> opted_out : lead.opt_out · user|api_key|assistant · lead exists
    paused --> opted_out : lead.opt_out · user|api_key|assistant · lead exists
    handoff --> opted_out : lead.opt_out · user|api_key|assistant · lead exists
    opted_out --> active : lead.opt_in · user|api_key · reason required
```
`paused`: no command sets it yet; it is a legal CHECK value only. The opt-out intent on a [Conversation](glossary.md) is orthogonal to this field: `lead.opt_out · user|api_key|assistant · clears intent, fails queued sends` and `lead.opt_out_resolve · user|api_key · clears intent` set and clear it ([lead-opt-out.ts:24](../packages/core/src/commands/lead-opt-out.ts#L24), [lead-opt-out-resolve.ts:20](../packages/core/src/commands/lead-opt-out-resolve.ts#L20)). A pending intent and a trashed lead blocked assistant sends when sends existed; the column keeps the record either way.

### 3.3 Message status — [conversations](domains/conversations.md)
The owned channel writes two states only: `received` for an inbound (`message.receive`) and `sent` for a reply (`message.reply`), because it delivers on write. The CHECK still accepts `queued | sending | delivered | read | failed`, the shape the first transport adds. The rule to restore with it: `failed` is reachable from every status, any other backward step is refused, and `sending` is never resent automatically because the provider may have accepted the message.

### 3.4 Outbox event — [architecture](architecture.md)
```mermaid
stateDiagram-v2
    [*] --> queued : command emit · any actor · in command transaction
    queued --> processing : worker claim · system · available_at reached, SKIP LOCKED
    processing --> processing : worker claim · system · locked_at older than 5 minutes
    processing --> done : worker done · system · locked_at matches
    processing --> queued : worker fail · system · attempts < 20, capped backoff
    processing --> failed : worker fail · system · attempts >= 20
```
Retries null internal event data only on final failure ([outbox.ts:58](../packages/core/src/outbox.ts#L58)).

### 3.5 Outbox lane — [architecture](architecture.md)
```mermaid
stateDiagram-v2
    closed --> open : 5 consecutive retryable failures
    open --> half_open : cooldown elapsed, one probe claimed (batch limit applies)
    half_open --> closed : the recorded probe row done
    half_open --> open : the recorded probe row failed (any error) or ended unknown, cooldown doubles
    open --> closed : lane.resume · user|api_key · owner/admin
    half_open --> closed : lane.resume · user|api_key · owner/admin
```

### 3.6 Inbound record — [ingestion](domains/ingestion.md)
```mermaid
stateDiagram-v2
    [*] --> received : inbound.accept · integration · raw payload stored before mapping
    received --> transformed : inbound.transform · system · neutral lead or property stored
    transformed --> loaded : inbound.load · system · lead.ingest from stored lead
    received --> blocked : inbound.transform · system · error provided, phase recorded
    transformed --> blocked : inbound.load · system · error provided, phase recorded
    blocked --> received : inbound.replay · user|api_key · transform failed, no live received event
    blocked --> transformed : inbound.replay · user|api_key · load failed, no live received event
```
Replay re-emits only when no live event of the type it would re-emit is queued or processing — a received event when resuming transform, a transformed one when resuming load ([inbound-replay.ts:27](../packages/core/src/commands/inbound-replay.ts#L27)).

### 3.6b CSV file — [ingestion](domains/ingestion.md)
```mermaid
stateDiagram-v2
    [*] --> pending_mapping : csv_file.upload · no template for the column hash
    loading --> loaded : csv_file.settle · no row pending, none failed
    loading --> partial : csv_file.settle · some loaded, some failed
    loading --> failed : csv_file.settle · every row failed
```
An upload whose hash has a template starts `loading`; `csv_file.start` approves one for a `pending_mapping` file; settle re-emits while rows remain; retry and retag requeue rows and keep the loaded ones. A row is an inbound record with `csv_file_id` and `load_state`, so the existing transform and load phases run per row.

### 3.7 Connection
```mermaid
stateDiagram-v2
    [*] --> active : connection.create · user|api_key · insert only
    active --> disabled : connection.disable · user|api_key|integration · was active
```
`connection.create` inserts `active` and cannot re-enable a disabled row; no command re-enables one today, because no vendor link exists to fill credentials again ([connection-create.ts:22](../packages/core/src/commands/connection-create.ts#L22)). The only sources are `csv` and `api`.

### 3.8 Deal stage — planned P1; no table or handler, command names are target labels
```mermaid
stateDiagram-v2
    classDef planned stroke-dasharray: 5 5
    [*] --> proposal : deal.create · user|api_key · planned P1
    proposal --> legal : deal.advance · user|api_key · planned P1
    legal --> win : deal.win · user|api_key · planned P1
    legal --> lost : deal.lose · user|api_key · reason required, planned P1
    class proposal,legal,win,lost planned
```

## 4. Cross-domain invariants
| Rule | Why | Enforced in |
| --- | --- | --- |
| Every write is a core command | UI, API, MCP and assistant share one validation and authorization path (D1) | [pipeline.ts](../packages/core/src/pipeline.ts), [catalog.ts](../packages/contracts/src/catalog.ts) |
| Side effects only via outbox in the command transaction | Worker owns delivery; no lost or duplicated work (D2) | [pipeline.ts:138](../packages/core/src/pipeline.ts#L138), [outbox.ts](../packages/core/src/outbox.ts) |
| Every tenant row has `account_id`, access goes through the scoped helper; RLS is the backstop | A missed scope must still fail closed | [scope.ts:14](../packages/core/src/db/scope.ts#L14), [RLS migrations](../packages/core/drizzle/), [architecture.md:96](architecture.md) |
| [Lead stage](glossary.md) ≠ [assistant state](glossary.md) (D4) | Funnel progress and automation control change independently | [schema.ts:139](../packages/core/src/db/schema.ts#L139), [stage.ts](../packages/core/src/leads/stage.ts), [leads.md](domains/leads.md) |
| Opt-out blocks every send until a human runs `lead.opt_in` | Legal exposure in MX and ES; renewed consent needs an actor and a reason | [lead-opt-in.ts](../packages/core/src/commands/lead-opt-in.ts) |
| One per-lead [assistant run](glossary.md) lease keeps one run in flight per lead | A run spans a model call, so a row lock would block its own commands | [lead-assistant-claim.ts](../packages/core/src/commands/lead-assistant-claim.ts), [assistant.md](domains/assistant.md) |
| One session per lead (`conversations` unique on account + lead) | The whole conversation is one context; a transport must not split one person across threads | [schema.ts](../packages/core/src/db/schema.ts), [conversation.ts](../packages/core/src/conversations/conversation.ts), [conversations.md](domains/conversations.md) |
| A send is refused for an opted-out lead, and for a trashed lead or an open opt-out intent when the actor is the assistant | Legal exposure and a runaway loop must fail before a message is stored | [message-reply.ts](../packages/core/src/commands/message-reply.ts), [leads.md](domains/leads.md) |
| Session memory holds fragments, never chat text or model output | A fragment is what the next run may read; a lead's words stay in the session | [conversation-remember.ts](../packages/core/src/commands/conversation-remember.ts), [memory.md](domains/memory.md) |
| Raw inbound is stored before mapping | A mapper bug must never lose the payload | [inbound-accept.ts](../packages/core/src/commands/inbound-accept.ts), [ingestion.md](domains/ingestion.md) |
| A paused lane loses nothing — rows wait unclaimed | A vendor outage must not burn attempts or hide work | [outbox.ts](../packages/core/src/outbox.ts), [lanes.ts](../apps/worker/src/lanes.ts), [architecture.md](architecture.md) |
| Quarantine is the only row without `account_id` | The account is unknown until the body parses; an operator must still see unparseable leads | [ingestion.md](domains/ingestion.md) |

## 5. Planned (not built)
- Phase 1 — [Deal](glossary.md): no deal table; [Deal stage](glossary.md): target machine in §3.8, no transition config; [Owner](glossary.md): no owner table or property FK. Lead assignment: no assignee field or command on a lead; Activity on a [Deal](glossary.md): activities are lead-only (`lead_id NOT NULL`); Activity `done`/complete: CHECK allows `done`, no command sets it. Activity `call` and `notification` kinds: CHECK allows them, only `appointment` is written.
- Phase 1 — per-account declarative mapping (JSONata): adapters map in code today; MCP server: no surface; every conversation transport beyond the owned channel: only `internal` ships, `channel` and `meta` are the adaptation points ([Channel](glossary.md)).
- Next milestone — Canonical [property shape](domains/properties.md), [vocabulary](domains/vocabulary.md) and projects are published in [contracts](../packages/contracts/src/property-shape.ts); storage, `property.upsert` and account vocabulary overrides are planned. Long-term memory across sessions: designed in [memory.md](domains/memory.md), no table and no command.
- Phase 0 — Quiet hours: availability governs booking, not send times; Send rate limits: the 8-replies-per-24h stop is in the worker, not a send policy. Phase not set — `assistant.ask`: no read-only query command; Soft delete on commercial rows: webhook subscriptions have `deleted_at`, inventory rows do not.
shortcut: diagrams are hand-written; generate them from one transition config per state machine once every machine has one (D5).
