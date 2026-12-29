# Model
## 1. Legend
How Temari's concepts relate and which state changes are legal. Terms: [glossary](glossary.md). Single-domain rules: [docs/domains/](domains/). This doc owns structure and cross-domain invariants. Solid = built: tables in [schema.ts](../packages/core/src/db/schema.ts), handlers in [commands/](../packages/core/src/commands/), commands in [catalog.ts](../packages/contracts/src/catalog.ts); dashed = planned with phase from [vision](vision.md). Phase 1: [Deal](glossary.md), deal stage, [Owner](glossary.md), lead assignment, MCP, per-account declarative mapping, activity on a deal, activity `call`/`notification` kinds; `paused` is a built state with no command setting it, and `assistant.ask`, send rate limits, commercial soft delete and Telegram are planned (§5). Mermaid ER entities cannot be dashed: planned entities carry `(planned P1)` in the relationship label and are listed in §5; single-domain rules are linked, never copied here. shortcut: diagrams are hand-written; generate them from one transition config per state machine once every machine has one (D5).
## 2. Concept map
Relations and cardinality only; columns live in the schema. [Deal](glossary.md) and [Owner](glossary.md) are target shapes, not tables. Lead, property, project, zone, activity, message and account carry `metadata`, `ref_source` and `ref_id`; a lead ref is not unique and `lead_external_refs` keeps every source; `lead_merges` maps each merged old id to its survivor (ids only, chains flattened).
```mermaid
erDiagram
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
  ZONE["Zone"]
  ACCOUNT_VOCABULARY["Vocabulary override"]
  KNOWLEDGE_NOTE["Knowledge note"]
  PROPERTY_OPERATION["Property operation"]
  PROPERTY_SPEC["Spec / Amenity"]
  LEAD_EXTERNAL_REF["Lead external ref"]
  LEAD_MERGE["Lead merge"]
  LEAD_INTEREST["Lead interest"]
  LEAD_QUESTION["Open question"]
  WEBHOOK_SUBSCRIPTION["Webhook subscription"]
  MCP_SERVER["Host MCP server"]
  ACCOUNT_SECRET["Account secret"]
  MODEL_SLOT["Model slot"]
  TOKEN_USAGE["Token usage"]
  ASSISTANT_CONFIG["Assistant config"]
  OUTBOX_EVENT["Outbox event"]
  OUTBOX_LANE["Outbox lane"]
  QUARANTINED_INBOUND["Quarantined inbound (platform, no account)"]
  DEAL["Deal"]
  OWNER["Owner"]
  ACCOUNT ||--o{ API_KEY : issues
  ACCOUNT ||--o{ AVAILABILITY : defines
  ACCOUNT ||--o{ LEAD : holds
  LEAD ||--o{ LEAD_CONTACT : has
  LEAD ||--o{ LEAD_INQUIRY : receives
  LEAD ||--o{ LEAD_EXTERNAL_REF : identified_by
  LEAD ||--o{ LEAD_MERGE : "old ids merge into"
  LEAD ||--o{ LEAD_INTEREST : records
  LEAD ||--o{ LEAD_LOG : records
  LEAD ||--o{ LEAD_QUESTION : asks
  PROPERTY ||--o{ LEAD_INTEREST : "linked in"
  ACCOUNT ||--o{ CONNECTION : owns
  LEAD ||--o| CONVERSATION : has
  CONVERSATION ||--o{ MESSAGE : contains
  CONVERSATION ||--o{ SESSION_MEMORY : remembers
  CONNECTION ||--o{ INBOUND_RECORD : receives
  ACCOUNT ||--o{ CSV_MAPPING : saves
  LEAD |o--o{ INBOUND_RECORD : "mapped from"
  LEAD |o--o{ ACTIVITY : schedules
  PROPERTY |o--o{ ACTIVITY : "visit for"
  ACCOUNT ||--o{ PROPERTY : holds
  PROJECT ||--o{ PROPERTY : groups
  ACCOUNT ||--o{ PROJECT : holds
  ACCOUNT ||--o{ ZONE : holds
  ACCOUNT ||--o{ ACCOUNT_VOCABULARY : overrides
  ACCOUNT ||--o{ KNOWLEDGE_NOTE : holds
  PROPERTY ||--o{ PROPERTY : parents
  PROPERTY ||--o{ PROPERTY_OPERATION : offers
  PROPERTY ||--o{ CHARGE : costs
  PROPERTY ||--o{ PROPERTY_SPEC : describes
  ACCOUNT ||--o{ WEBHOOK_SUBSCRIPTION : registers
  ACCOUNT ||--o{ MCP_SERVER : registers
  ACCOUNT ||--o{ ACCOUNT_SECRET : stores
  ACCOUNT_SECRET ||--o{ MODEL_SLOT : backs
  ACCOUNT ||--o{ MODEL_SLOT : configures
  ACCOUNT ||--o{ TOKEN_USAGE : tracks
  ACCOUNT ||--o{ ASSISTANT_CONFIG : versions
  ACCOUNT ||--o{ CALENDAR : holds
  PROPERTY ||--o{ PROPERTY_CHANGE : records
  ASSISTANT_CONFIG |o--o{ CONVERSATION : "pins (round-robin)"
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
    [*] --> new : lead.ingest · api_key|operator|system · valid contact
    new --> contacted : message.delivery · api_key|operator|system · first reply reported sent or delivered, not opted out
    contacted --> appointment : appointment.book · api_key|operator|assistant · assistant active if automated; host force bypasses availability and capacity
    new --> appointment : appointment.book · api_key|operator|assistant · assistant active if automated; host force bypasses availability and capacity
    new --> trash : lead.trash · api_key|operator · reason required
    contacted --> trash : lead.trash · api_key|operator · reason required
    appointment --> trash : lead.trash · api_key|operator · reason required
    new --> discarded : lead.discard · assistant|api_key|operator · reason required
    contacted --> discarded : lead.discard · assistant|api_key|operator · reason required
    appointment --> discarded : lead.discard · assistant|api_key|operator · reason required
    trash --> new : lead.reopen · api_key|operator · stage was trash
    discarded --> new : lead.reopen · api_key|operator · stage was discarded
    discarded --> new : message.receive · last discard was assistant, assistant active, no opt-out pending or requested
```
### 3.1b Activity status — [activities](domains/activities.md)
`scheduled → done · appointment.outcome · api_key|operator · kind appointment, lead present, starts_at <= now, outcome held|no_show`; `scheduled → scheduled · appointment.update · api_key|operator|assistant · kind appointment, scheduled, by id or ref, at least one change; a new time or length reruns booking checks excluding itself, force api_key|operator only, assistant active|handoff only`; `scheduled → cancelled · appointment.cancel · api_key|operator|assistant · kind appointment, scheduled, by id or ref, assistant active|handoff only`; `done` requires an outcome and a `no_show` on a `handoff` lead resumes it to `active` (§3.2). Busy time is an appointment with no lead, booked with `force` by api_key|operator, counts against capacity and moves no stage; an appointment may link an optional property. Updating emits `temari.appointment.updated.v1` with `previous_starts_at`; moving a visit reschedules its reminders for the new time.
### 3.2 Assistant state and opt-out intent — [assistant](domains/assistant.md), [conversations](domains/conversations.md)
```mermaid
stateDiagram-v2
    active --> handoff : lead.handoff · api_key|operator|assistant · not opted_out, not already handoff
    active --> handoff : human message.reply|message.send_email · api_key|operator · human_reply stop_assistant, not opted_out
    paused --> handoff : lead.handoff · api_key|operator|assistant · not opted_out
    paused --> active : lead.assistant_resume · api_key|operator · not opted_out
    handoff --> active : lead.assistant_resume · api_key|operator · not opted_out
    handoff --> active : appointment.outcome · api_key|operator · no_show
    active --> opted_out : lead.opt_out · api_key|operator|assistant · lead exists
    paused --> opted_out : lead.opt_out · api_key|operator|assistant · lead exists
    handoff --> opted_out : lead.opt_out · api_key|operator|assistant · lead exists
    opted_out --> active : lead.opt_in · api_key|operator · reason required
```
`lead.opt_in` is the only exit from `opted_out`; `lead.assistant_resume` rejects that state and points to `lead.opt_in`. `paused`: no command sets it yet; it is a legal CHECK value only. The opt-out intent on a [Conversation](glossary.md) is orthogonal to this field: `lead.opt_out · api_key|operator|assistant · clears intent, fails queued sends` and `lead.opt_out_resolve · api_key|operator · clears intent` set and clear it ([lead-opt-out.ts:24](../packages/core/src/commands/lead-opt-out.ts#L24), [lead-opt-out-resolve.ts:20](../packages/core/src/commands/lead-opt-out-resolve.ts#L20)). A pending intent and a trashed or discarded lead blocked assistant sends when sends existed; the column keeps the record either way. The conversation also carries `tags` (`complaint | legal | broker | seller`, default empty) set and cleared by `conversation.tag` / `conversation.untag` and returned by `lead.get` ([conversation tag](glossary.md)); `listening` (boolean, default false, meaningful only in `handoff`, copied from the pinned `after_handoff` knob on handoff and overridden by `conversation.listen_set`, with `lead.get` gating it on `handoff`); and `handoff_note` / `handoff_note_at` (newest note from an accepted `lead.handoff`; `lead.get` returns it only while the state is `handoff`, and the next handoff replaces it or clears it when it carries no note). An assistant `lead.handoff` of a lead already in `handoff` with a note changes no state, sends no handoff text and emits `temari.lead.handed_off.v1` with `repeat: true`; any other repeat does nothing. The conversation also carries a nullable `typing_until` timestamp set 10 seconds ahead by `message.typing` (`typing | recording | stopped`, no event) and cleared by `stopped` or a new inbound ([conversation typing](domains/conversations.md)).
A handoff schedules one `lead.handoff_check` an hour after the handoff (or after the team's next opening): it emits `temari.lead.handoff_unanswered.v1` only while the lead is still in `handoff` with no person's sent message, logged call or booked visit since `handed_off_at`, and changes no state ([assistant handoff check](domains/assistant.md)).
### 3.3 Message status — [conversations](domains/conversations.md)
An inbound is written `received` (`message.receive`). Every outbound reply is written `queued` (`message.reply`) and emits `temari.message.delivery_requested.v1` for the host with its channel and nullable service, routed to the last inbound pair's stored route. `message.delivery` moves the row: `queued → sent → delivered → read`, `failed` reachable from every status and terminal (no `sent` or `delivered` from `failed`), any other backward step refused. `message.delivery` on the first `sent` or `delivered` is what moves the lead to `contacted`. `message.log` (api_key|operator) writes a host-logged past message with `logged = true`, `created_at = occurred_at` and status `sent` (outbound) or `received` (inbound); it emits no event and moves no lead, route, opt-out, send window or delivery state, and the assistant ignores logged rows for dedupe, turn budget, follow-up staleness and greeting. `message.edit` (api_key|operator) adds a [version](glossary.md) per edit and never a second row; `message.react` (api_key|operator) sets `messages.reaction` and never a status. Neither moves the status above. `message.delete` (api_key|operator) sets `messages.deleted_at` once and keeps the text, versions and status; it moves nothing else, and a later edit of a deleted message writes nothing. `message.receive` and `message.log` store `reply_to` in `meta` ([reply to](glossary.md)). `message.media_describe` (assistant|api_key|operator) updates the text of one media link on a stored message in place with no event and no run; the row is locked so concurrent describes of different links both survive.
### 3.4 Outbox event — [architecture](architecture.md)
```mermaid
stateDiagram-v2
    [*] --> queued : command emit · any actor · in command transaction
    queued --> processing : worker claim · system · available_at reached, SKIP LOCKED
    processing --> processing : worker claim · system · locked_at older than 5 minutes
    processing --> done : worker done · system · locked_at matches
    processing --> queued : worker fail · system · attempts < 20, capped backoff
    processing --> failed : worker fail · system · attempts >= 20
    failed --> queued : event.retry · api_key|operator · attempts reset to 0
```
Done internal events lose their data ([outbox.ts](../packages/core/src/outbox.ts)); a failed event keeps its envelope until `event.retry`. `lead.purge` deletes the lead's events in any state.
### 3.5 Outbox lane — [architecture](architecture.md)
```mermaid
stateDiagram-v2
    closed --> open : 5 consecutive retryable failures
    open --> half_open : cooldown elapsed, one probe claimed (batch limit applies)
    half_open --> closed : the recorded probe row done
    half_open --> open : the recorded probe row failed (any error) or ended unknown, cooldown doubles
    open --> closed : lane.resume · api_key|operator
    half_open --> closed : lane.resume · api_key|operator
```
### 3.6 Inbound record — [ingestion](domains/ingestion.md)
```mermaid
stateDiagram-v2
    [*] --> received : CSV/API inbound · system · raw payload stored before mapping
    received --> transformed : inbound.transform · system · neutral lead or property stored
    transformed --> loaded : inbound.load · system · lead.ingest from stored lead
    received --> blocked : inbound.transform · system · error provided, phase recorded
    transformed --> blocked : inbound.load · system · error provided, phase recorded
    blocked --> received : inbound.replay · api_key|operator · transform failed, no live received event
    blocked --> transformed : inbound.replay · api_key|operator · load failed, no live received event
```
### 3.6b CSV file — [ingestion](domains/ingestion.md)
```mermaid
stateDiagram-v2
    [*] --> pending_mapping : csv_file.upload · no template for the column hash
    loading --> loaded : csv_file.settle · no row pending, none failed
    loading --> partial : csv_file.settle · some loaded, some failed
    loading --> failed : csv_file.settle · every row failed
```
### 3.7 Connection
```mermaid
stateDiagram-v2
    [*] --> active : connection.create · api_key|operator · insert only
    active --> disabled : connection.disable · api_key|operator|integration · was active
```
`connection.create` inserts `active` and cannot re-enable a disabled row; no command re-enables one today, because no vendor link exists to fill credentials again ([connection-create.ts:22](../packages/core/src/commands/connection-create.ts#L22)). The only sources are `csv` and `api`.
### 3.8 Deal stage — planned P1; no table or handler, command names are target labels
```mermaid
stateDiagram-v2
    classDef planned stroke-dasharray: 5 5
    [*] --> proposal : deal.create · api_key|operator · planned P1
    proposal --> legal : deal.advance · api_key|operator · planned P1
    legal --> win : deal.win · api_key|operator · planned P1
    legal --> lost : deal.lose · api_key|operator · reason required, planned P1
    class proposal,legal,win,lost planned
```
## 4. Cross-domain invariants
| Rule | Why | Enforced in |
| --- | --- | --- |
| Every write is a core command | UI, API, MCP and assistant share one validation and authorization path (D1) | [pipeline.ts](../packages/core/src/pipeline.ts), [catalog.ts](../packages/contracts/src/catalog.ts) |
| Side effects only via outbox in the command transaction | Worker owns delivery; no lost or duplicated work (D2) | [pipeline.ts:138](../packages/core/src/pipeline.ts#L138), [outbox.ts](../packages/core/src/outbox.ts) |
| Every tenant row has `account_id`, access goes through the scoped helper; RLS is the backstop | A missed scope must still fail closed | [scope.ts:14](../packages/core/src/db/scope.ts#L14), [schema.ts](../packages/core/src/db/schema.ts) (`pgPolicy`), [security-pre.sql](../packages/core/src/db/security-pre.sql), [security.sql](../packages/core/src/db/security.sql), [architecture.md:96](architecture.md) |
| [Lead stage](glossary.md) ≠ [assistant state](glossary.md) (D4) | Funnel progress and automation control change independently | [schema.ts:139](../packages/core/src/db/schema.ts#L139), [stage.ts](../packages/core/src/leads/stage.ts), [leads.md](domains/leads.md) |
| Opt-out blocks every send until a caller runs `lead.opt_in`, the only exit from `opted_out` | Legal exposure in MX and ES; renewed consent needs an actor and a reason | [lead-opt-in.ts](../packages/core/src/commands/lead-opt-in.ts) |
| First contact starts only when the account's [first-contact](glossary.md) setting is `auto` or the lead carries `first_contact: true`; `false` blocks it, and opt-out still wins | Proactive contact is an account choice; answering an inbound the lead started is not | [lead.ts](../packages/contracts/src/commands/lead.ts), [triggers.ts](../apps/worker/src/assistant/triggers.ts), [assistant.md](domains/assistant.md) |
| One per-lead [assistant run](glossary.md) lease keeps one run in flight per lead | A run spans a model call, so a row lock would block its own commands | [lead-assistant-claim.ts](../packages/core/src/commands/lead-assistant-claim.ts), [assistant.md](domains/assistant.md) |
| One session per lead (`conversations` unique on account + lead) | The whole conversation is one context; a transport must not split one person across threads | [schema.ts](../packages/core/src/db/schema.ts), [conversation.ts](../packages/core/src/conversations/conversation.ts), [conversations.md](domains/conversations.md) |
| A send is refused for an opted-out lead, and for a trashed or discarded lead or an open opt-out intent when the actor is the assistant | Legal exposure and a runaway loop must fail before a message is stored | [message-reply.ts](../packages/core/src/commands/message-reply.ts), [leads.md](domains/leads.md) |
| Session memory holds fragments, never chat text or model output | A fragment is what the next run may read; a lead's words stay in the session | [conversation-remember.ts](../packages/core/src/commands/conversation-remember.ts), [memory.md](domains/memory.md) |
| Raw inbound is stored before mapping | A mapper bug must never lose the payload | [ingestion.md](domains/ingestion.md) |
| A paused lane loses nothing — rows wait unclaimed | A vendor outage must not burn attempts or hide work | [outbox.ts](../packages/core/src/outbox.ts), [lanes.ts](../apps/worker/src/lanes.ts), [architecture.md](architecture.md) |
| [Zone](glossary.md) names and aliases are unique per account after folding, and a zone matches effective property places | One word means one alias or group, and an inherited place must match like an own one | [zone.ts](../packages/core/src/inventory/zone.ts), [properties.md](domains/properties.md) |
| Location search resolves zone, place, label, then fuzzy, and reports `none` instead of dropping the filter | Unresolved place text must never widen inventory results | [property.ts](../packages/core/src/queries/property.ts), [properties.md](domains/properties.md) |
| An inventory scope (agent tags, chat tags, one home) limits every assistant read of homes, zones and projects, and a property change is written in the upsert's transaction | A home outside the chat's scope must never reach the model; a change is a fact the chat can cite | [scope.ts](../packages/core/src/inventory/scope.ts), [property.ts](../packages/core/src/inventory/property.ts), [properties.md](domains/properties.md) |
| Quarantine is the only row without `account_id` | The account is unknown until the body parses; an operator must still see unparseable leads | [ingestion.md](domains/ingestion.md) |
| Availability and appointments belong to the Account: the default calendar plus named calendars, each with its own weekly hours, timezone and visit capacity (1–50, default 1); a calendar's capacity caps overlapping scheduled appointments including busy time (one place each), a visit may link one property, and moving a visit reruns the same checks excluding itself | A double-booked calendar breaks the promise made to the lead; blocking time must hold a place, visits must show which property they are for, and a moved visit must not collide with itself | [schema.ts](../packages/core/src/db/schema.ts), [availability-set.ts](../packages/core/src/commands/availability-set.ts), [appointment-book.ts](../packages/core/src/commands/appointment-book.ts), [appointment-update.ts](../packages/core/src/commands/appointment-update.ts), [slots.ts](../packages/core/src/assistant/slots.ts) |
## 5. Planned (not built)
- Phase 1 — [Deal](glossary.md): no deal table; [Deal stage](glossary.md): target machine in §3.8, no transition config; [Owner](glossary.md): no owner table or property FK. Lead assignment: no assignee field or command on a lead; Activity on a [Deal](glossary.md): activities have no `deal_id` (only appointments may be account-level busy time with `lead_id` null); Activity `done`/complete outside appointments: CHECK allows `done`, no command sets it. Activity `call` and `notification` kinds: CHECK allows them, only `appointment` is written. Per-account declarative mapping (JSONata): adapters map in code today; MCP server: no surface. No transports ship: the host owns every channel and service and delivers `temari.message.delivery_requested.v1` itself; `channel`, `service` and `meta` are only tags ([Channel](glossary.md)).
- Next milestone — Canonical [property shape](domains/properties.md), [vocabulary](domains/vocabulary.md) and projects are published in [contracts](../packages/contracts/src/property-shape.ts) and stored through their commands; zones and place search are built; geocoding is planned. Long-term memory across sessions: designed in [memory.md](domains/memory.md), no table and no command. Phase 0 — Send rate limits: the 8-replies-per-24h stop is in the worker, not a send policy. Phase not set — `assistant.ask`: no read-only query command; Soft delete on commercial rows: webhook subscriptions have `deleted_at`, inventory rows do not.
