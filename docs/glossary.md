# Glossary

This file is the only place where terms are defined. Other docs link here and do not redefine terms. Every entry is one line.

Structure (relations, state machines) lives in model.md.

## Tenancy

- **Account** — the tenant: a brokerage or an independent agent. Every business row carries `account_id`.
- **User** — a person who logs into an account. One user can belong to several accounts through a membership with a role (`owner | admin | agent`).
- **API key** — a credential scoped to one account. Its rights are its grants intersected with the creator's current rights.
- **Session** — a short-lived API key for the panel, held in the `tmr_session` httpOnly cookie and trusted only with an allowlisted Origin.
- **Waitlist entry** — an email that records interest, from the landing form or from a login attempt that the signup allowlist refuses; it has no effect on who can create a User.
- **Actor** — whoever issued a command: `user | assistant | api_key | system | integration`. It is stamped on every event.

## CRM

- **Lead** — a person in the lead funnel of one account. Leads are deduplicated per account by normalized phone (E.164) and email.
- **Lead stage** — `new → contacted → appointment`, plus `trash`. Trash is a stage with a required reason, and a trashed lead can be reopened. Moves only through one guarded transition table; see model.md.
- **Panel words** — stages `new | contacted | appointment | trash` are Nuevo, Contactado, Cita, Descartado; assistant states `active | paused | handoff | opted_out` are Asistente activo, En pausa, Con humano, Dio de baja.
- **Deal** — a commercial opportunity that links a lead to a property. Created when a lead moves past appointment. (planned, phase 1)
- **Deal stage** — `proposal → legal → win | lost`. `lost` requires a reason. `win` and `lost` are terminal. (planned, phase 1)
- **Activity** — a scheduled or logged item on a lead or deal: `call | appointment | notification`. In the original brief this was called an "event". It was renamed so that "event" can keep its meaning below.
- **Availability** — an agent's weekly open slots (weekday, local start/end, IANA timezone) that appointments must fit inside.
- **Availability slot** — one weekly open window in an agent's availability; appointments must fit inside it.
- **Owner** — the person or company that owns a property (propietario). An owner is not a user. (planned, phase 1)
- **Property** — one inventory row with kind `terrain | house | building | unit`, a nullable parent (a unit under a building; a standalone unit has none) and status `draft | available | reserved | closed`.
- **Property operation** — one `sale` (ownership transfer) or `rental` (use allowance) row on a property. One property can hold both.
- **Property spec** — a typed characteristic (`unit` scope) or communal amenity (`group` scope, inherited from the parent building).
- **External ref** — the external-source identity of a property, unique per account and source. Several refs can point to one property after a user merge.
- **Location** — coordinates on a property. Hierarchical place names are optional labels, not a canonical tree until map search needs one.

## Messaging

- **Channel** — the transport a conversation rides on: `internal | whatsapp | sms | email`. `internal` is the chat entity Temari owns and the only one built; the rest are transports that adapt over it.
- **Session** — the single [Conversation](#) a lead has. Transport differences (body cap, async delivery, provider thread) live in its `meta`, never in agent logic.
- **Lead contact** — a phone or email on a lead, unique per account and normalized value, with one primary of each kind.
- **Lead inquiry** — one inbound arrival appended to a lead, carrying source, source ref, the optional inbound record and any conflict lead ids.
- **Conflict lead** — another lead whose contacts matched the same inquiry; the phone match wins and the conflict is recorded on the inquiry.
- **Opt-out intent** — an open baja request on a lead, closed only by `lead.opt_out` or `lead.opt_out_resolve`.
- **Conversation** — the session between one lead and the account: one row per lead, channel plus transport metadata.
- **Message** — one inbound or outbound item in a conversation. It carries the transport's message ID for dedup.
- **Session memory** — short text fragments of durable facts (budget, zone, timing, stage moves) appended to a conversation after a turn by [compaction](domains/memory.md) and fed back to the assistant.
- **Compaction** — turning finished turns into session memory fragments, so the next run reads facts instead of re-deriving them.
- **Assistant state** — orthogonal to lead stage: `active | paused | handoff | opted_out`. Never merge it into the funnel stage; `opted_out` ends only by a human `lead.opt_in`.
- **Assistant run** — one fenced execution of the assistant for a lead, from an event trigger to lease release.
- **Assistant lease** — a fenced per-lead claim held for one run, expiring by TTL; release is checked against the run id.
- **Handoff** — the assistant stops and a human owns the conversation. Only a human command resumes the assistant.
- **Template** — a provider-approved message, needed on WhatsApp outside the 24h window.
- **Dispatch claim** — the one-time claim that moves a message from `queued` to `sending`.

## Plumbing

- **Account secret** — an account-owned credential (model key, provider token, endpoint base URL) stored encrypted under `SECRETS_KEY`, keyed by provider (`openai | anthropic | openai_compatible`) and label. Reads return only `last4`, version, rotation time and non-secret metadata.
- **Model slot** — a named app purpose (`chat | images | audio | transcripts`) bound to one account secret and one model id. A run resolves its slot at start; one secret can back several slots.
- **Command** — a named, validated request to change state (for example `lead.contact`, `deal.advance`). It is the only write path for UI, API, MCP and assistant alike.
- **Event** — an immutable fact emitted by a command (for example `lead.stage_changed`). It uses the standard envelope (CloudEvents-shaped) and is written to the outbox in the command's transaction.
- **Outbox** — the database table of pending events and side effects. A worker drains it with `FOR UPDATE SKIP LOCKED`.
- **Lane** — a queue key on an outbox row (`ingest:<connection_id>`, `send:<connection_id>`, `webhook:<subscription_id>`); a null lane is the default, with no breaker.
- **Circuit breaker** — a per-lane guard with states `closed | open | half_open`: after 5 consecutive retryable failures it stops claiming the lane's rows.
- **Probe** — one row claimed from an open lane after cooldown to test recovery; success closes the lane, failure reopens it with a doubled cooldown.
- **Subscription** — a consumer of events: webhook, channel sender, notifier or assistant trigger.
- **Webhook subscription** — an account's registered HTTPS endpoint for a chosen set of public events, with a delivery secret shown once.
- **Source** — where a lead came from: `csv | api | manual` (LeadSource). Connections use `csv | api` only; every vendor source and every conversation channel was removed.
- **Connection** — one account's provider link (source plus credentials), the tenant boundary for inbound routing and outbound sends.
- **Simulated channel** — an account connection that lets an operator reply as a reserved test lead, gated by identity rather than by an environment flag.
- **Inbound record** — a raw payload stored verbatim before any mapping, deduplicated by the provider dedup key per connection (a canonical payload hash is the fallback when no key is supplied); states `received → transformed → loaded`, or `blocked` at the failed phase, where replay resumes.
- **ETL phase** — one of `extract | transform | load`; the record carries the phase that failed so replay resumes there.
- **Quarantined inbound** — an unparseable body kept encrypted under `SECRETS_KEY`, deduped by body hash and readable only by the platform operator; it has no `account_id` because the account is unknown until the body parses.
- **Mapping** — a per-account declarative transform from an inbound record to a command. CSV mappings are saved per account (`csv_mappings`) and applied to one target kind; other sources use the built-in default mapper.
- **Mailbox lease** — a bounded claim of one mailbox by one poller; cursor writes are fenced by owner and expected cursor.
- **Cursor** — the provider position of the last read mailbox item: a Gmail history id, a Graph deltaLink or a first-sync date.
- **Model call** — one logged LLM request with model, slot, tokens, latency and outcome; no prompt or reply text is stored.
- **Idempotency key** — a retry key scoped to an account and command; webhook fan-out uses `webhook.fanout:<event id>`.
- **Adapter** — vendor-specific code at the edge (channel provider, source, portal). Deleting an adapter must not need a data migration.

## Market words (UI copy, never identifiers)

| Concept | MX | ES |
| --- | --- | --- |
| Bedrooms | recámaras | habitaciones |
| Neighborhood | colonia | barrio |
| Pool | alberca | piscina |
| Apartment | departamento | piso |
