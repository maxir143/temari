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
  CONVERSATION["Conversation"]
  MESSAGE["Message"]
  CONNECTION["Connection"]
  INBOUND_RECORD["Inbound record"]
  ACTIVITY["Activity"]
  AVAILABILITY["Availability"]
  PROPERTY["Property"]
  PROPERTY_OPERATION["Property operation"]
  PROPERTY_SPEC["Property spec"]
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
  CONNECTION ||--o{ CONVERSATION : carries
  LEAD ||--o{ CONVERSATION : has
  CONVERSATION ||--o{ MESSAGE : contains
  CONNECTION ||--o{ INBOUND_RECORD : receives
  LEAD |o--o{ INBOUND_RECORD : "mapped from"
  LEAD ||--o{ ACTIVITY : schedules
  USER |o--o{ ACTIVITY : assigned
  ACCOUNT ||--o{ PROPERTY : holds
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
    new --> contacted : message.send · user|api_key|assistant · canSend ok, connection active
    new --> appointment : appointment.book · user|api_key|assistant · assistant active if automated, slot free
    contacted --> appointment : appointment.book · user|api_key|assistant · assistant active if automated, slot free
    new --> trash : lead.trash · user|api_key · reason required
    contacted --> trash : lead.trash · user|api_key · reason required
    appointment --> trash : lead.trash · user|api_key · reason required
    trash --> new : lead.reopen · user|api_key · stage was trash
```
Booking on `trash` is refused — reopen first; sending at a later stage does not move it back ([appointment-book.ts](../packages/core/src/commands/appointment-book.ts), [message-send.ts](../packages/core/src/commands/message-send.ts)).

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
`paused`: no command sets it yet; it is a legal CHECK value only. The opt-out intent on a [Conversation](glossary.md) is orthogonal to this field: `message.receive · integration · keyword sets optOutRequestedAt` ([message-receive.ts:105](../packages/core/src/commands/message-receive.ts#L105)); `lead.opt_out · user|api_key|assistant · clears intent, fails queued sends` and `lead.opt_out_resolve · user|api_key · clears intent` clear it ([lead-opt-out.ts:24](../packages/core/src/commands/lead-opt-out.ts#L24), [lead-opt-out-resolve.ts:20](../packages/core/src/commands/lead-opt-out-resolve.ts#L20)). A pending intent and a trashed lead block assistant sends, not human sends ([policy.ts](../packages/core/src/conversations/policy.ts)).

### 3.3 Message status — [conversations](domains/conversations.md)
```mermaid
stateDiagram-v2
    [*] --> queued : message.send · user|api_key|assistant · canSend ok
    queued --> sending : message.dispatch · integration · atomic claim on queued only
    queued --> failed : lead.opt_out · user|api_key|assistant · queued sends of that lead
    queued --> failed : message.dispatch · integration · opted_out or pending assistant intent
    sending --> queued : message.requeue · integration · explicit; automatic only on 429, 503 for Twilio, or a retryable email OAuth token refresh before any provider call
    sending --> queued : message.retry · user|api_key · human confirmed not delivered
    sending --> sent : message.status · integration · provider accepted, forward-only
    sent --> delivered : message.status · integration · provider callback, forward-only
    delivered --> read : message.status · integration · provider callback, forward-only
    sending --> failed : message.status · integration · provider error, forward-only
    [*] --> received : message.receive · integration · inbound dedup by provider id
```
`failed` is reachable from every status; any other backward step is refused ([message-status.ts:9](../packages/core/src/commands/message-status.ts#L9)). `sending` is never resent automatically: a crash after the provider call leaves it in `sending` ([outbound.ts:77](../apps/worker/src/outbound.ts#L77)).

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
    received --> transformed : inbound.transform · system · neutral lead stored
    transformed --> loaded : inbound.load · system · lead.ingest from stored lead
    received --> blocked : inbound.transform · system · error provided, phase recorded
    [*] --> blocked : inbound.skip · integration · import row unreadable, phase transform
    transformed --> blocked : inbound.load · system · error provided, phase recorded
    blocked --> received : inbound.replay · user|api_key · transform failed, no live received event
    blocked --> transformed : inbound.replay · user|api_key · load failed, no live received event
```
Replay re-emits only when no live event of the type it would re-emit is queued or processing — a received event when resuming transform, a transformed one when resuming load ([inbound-replay.ts:27](../packages/core/src/commands/inbound-replay.ts#L27)).

### 3.7 Connection
```mermaid
stateDiagram-v2
    [*] --> active : connection.create · user|api_key · insert only
    active --> disabled : connection.disable · user|api_key|integration · was active
    disabled --> active : connection.link_meta_page · integration · OAuth upsert
    disabled --> active : connection.link_email · integration · OAuth callback with status active
    disabled --> active : connection.connect_twilio · user|api_key · upsert with credentials
```
`connection.create` inserts `active` and cannot re-enable a disabled row; only the three OAuth/credential commands above do ([connection-create.ts:22](../packages/core/src/commands/connection-create.ts#L22)). Invalid grant disables with an `integration` actor ([outbound.ts:99](../apps/worker/src/outbound.ts#L99)).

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
| Opt-out blocks every send until a human runs `lead.opt_in` | Legal exposure in MX and ES; renewed consent needs an actor and a reason | [policy.ts:48](../packages/core/src/conversations/policy.ts#L48), [lead-opt-in.ts](../packages/core/src/commands/lead-opt-in.ts) |
| One per-lead [assistant run](glossary.md) lease keeps one reply in flight across channels | A run spans a model call, so a row lock would block its own commands | [lead-assistant-claim.ts](../packages/core/src/commands/lead-assistant-claim.ts), [assistant.md](domains/assistant.md) |
| `sending` is never resent automatically | Provider may have accepted the message; a duplicate is worse than a missing reply | [outbound.ts:77](../apps/worker/src/outbound.ts#L77), [message-requeue.ts](../packages/core/src/commands/message-requeue.ts) |
| One address belongs to one lead (`lead_contacts` unique on account + kind + value), so channel + address + connection identifies one lead | Dedup and delivery must not split one person across conversations | [schema.ts:266](../packages/core/src/db/schema.ts#L266), [conversation.ts:57](../packages/core/src/conversations/conversation.ts#L57), [conversations.md](domains/conversations.md) |
| Raw inbound is stored before mapping | A mapper bug must never lose the payload | [inbound-accept.ts](../packages/core/src/commands/inbound-accept.ts), [ingestion.md](domains/ingestion.md) |
| A paused lane loses nothing — rows wait unclaimed | A vendor outage must not burn attempts or hide work | [outbox.ts](../packages/core/src/outbox.ts), [lanes.ts](../apps/worker/src/lanes.ts), [architecture.md](architecture.md) |
| Quarantine is the only row without `account_id` | The account is unknown until the body parses; an operator must still see unparseable leads | [ingestion.md](domains/ingestion.md) |

## 5. Planned (not built)
- Phase 1 — [Deal](glossary.md): no deal table; [Deal stage](glossary.md): target machine in §3.8, no transition config; [Owner](glossary.md): no owner table or property FK.
- Phase 1 — Lead assignment: no assignee field or command on a lead; Activity on a [Deal](glossary.md): activities are lead-only (`lead_id NOT NULL`); Activity `done`/complete: CHECK allows `done`, no command sets it.
- Phase 1 — Activity `call` and `notification` kinds: CHECK allows them, only `appointment` is written; per-account declarative mapping (JSONata): adapters map in code today; MCP server: no surface; Telegram channel: CHECK has `whatsapp | sms | email` only ([Channel](glossary.md)).
- Phase 0 — Quiet hours: availability governs booking, not send times; Send rate limits: the 8-replies-per-24h stop is in the worker, not a send policy. Phase not set — `assistant.ask`: no read-only query command; Soft delete on commercial rows: webhook subscriptions have `deleted_at`, inventory rows do not.

shortcut: diagrams are hand-written; generate them from one transition config per state machine once every machine has one (D5).
