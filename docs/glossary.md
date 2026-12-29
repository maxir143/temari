# Glossary

This file is the only place where terms are defined. Other docs link here and do not redefine terms. Every entry is one line.

Structure (relations, state machines) lives in model.md.

## Tenancy

- **Account** — the tenant: a brokerage or an independent agent, identified by its email; the pivot of every setting. Every business row carries `account_id`.
- **Operator key** — the root credential from env `OPERATOR_KEY`: creates accounts and, with `X-Account`, acts on any account with all scopes; disabled when unset and never accepted on MCP.
- **API key** — a credential scoped to one account. Its rights are its stored scopes.
- **Actor** — whoever issued a command: `assistant | api_key | operator | system | integration`. It is stamped on every event.

## CRM

- **Lead** — a person in the lead funnel of one account. Leads are deduplicated per account by normalized phone (E.164) and email.
- **Merge** — `lead.merge { lead_id, merged_lead_id }` folds the merged lead into the survivor (`lead_id`), moving its children and mapping the old id in `lead_merges`; repeating the same merge succeeds with no event. See [model.md](model.md).
- **Lead stage** — `new → contacted → appointment`, plus `trash` and `discarded`. Both terminal stages require a reason and can be reopened to `new`; trash is a human decision, while discarded is also the assistant's signal that the offered property is not a match. Moves only through one guarded transition table; see model.md. Trash keeps all the lead's data, and `lead.reopen` brings it back.
- **Discarded** — lead stage for a lead that is not a match for the offered property; moves there from `new | contacted | appointment` through `lead.discard` (assistant, user or api_key) with a required reason, stops automated sends and booking like `trash`, and returns to `new` by `lead.reopen` or, after an assistant discard only, by the lead's next inbound while active with no opt-out (see leads.md).
- **Lead interest** — a property linked to a lead because the lead showed interest in it or because it was offered to them.
- **Lead log entry** — one host-reported action on a lead (`home_viewed | search | email_sent | email_clicked | email_opened | deal_won | deal_lost`) with its time, optional property links, short summary, metadata and Ref; stored by `lead.log` and read by `lead.log_list`, it is context only and never triggers a reply. Visits, calls and messages are not log entries.
- **Open question** — a fact the assistant did not have, which it told the lead a person would confirm or offered to ask a person about. `lead.question_save` stores it with the lead's inbound message and an optional property; `lead.question_answer` sets its answer and answered time (no status); the same question is not stored twice. See [leads](domains/leads.md).
- **Lead card** — the compact Spanish object computed from the owning tables for every assistant reply: contacts, current qualification, linked homes with their furthest state, upcoming and past visits and notes; it replaces `memoria` in `<lead_data>` and is never stored.
- **Panel words** — stages `new | contacted | appointment | trash | discarded` are Nuevo, Contactado, Cita, Descartado, Descartado por el asistente; assistant states `active | paused | handoff | opted_out` are Asistente activo, En pausa, Con humano, Dio de baja.
- **Deal** — a commercial opportunity that links a lead to a property. Created when a lead moves past appointment. (planned, phase 1)
- **Deal stage** — `proposal → legal → win | lost`. `lost` requires a reason. `win` and `lost` are terminal. (planned, phase 1)
- **Activity** — a scheduled or logged item on a lead or account: `call | appointment | notification`. In the original brief this was called an "event". It was renamed so that "event" can keep its meaning below.
- **Busy time** — a scheduled appointment with no lead (`activities.lead_id` null), recorded with `force` by `api_key` or `operator` to block calendar time; it occupies one place of visit capacity, has no visit outcome, moves no lead stage and can be cancelled like any appointment.
- **Visit outcome** — how a started appointment with a lead ended: `held` or `no_show`, recorded by an `api_key` or `operator` on a scheduled appointment whose start time has passed.
- **Visit capacity** — how many scheduled appointments may overlap in one calendar (1–50, default 1); the default calendar uses `account.visit_capacity_set`, a named calendar its own `visit_capacity` from `calendar.set`.
- **No-show** — a visit outcome of `no_show`; on it a `handoff` lead returns to `active` for its rebook run and emits `assistant_resumed` with cause `no_show`, which the worker ignores so the lead gets one rebook message.
- **Calendar** — a named account calendar (slug, timezone, weekly hours, visit capacity 1–50, set by `calendar.set`) an agent or visit may use; null means the account default calendar. Calendars are independent: one person on two calendars can be double-booked.
- **Meeting mode** — the format of a visit: `in_person | online`; an online visit may carry a meeting link.
- **Inventory tag** — a host slug (`^[a-z0-9_-]{1,40}$`) on a property; an agent's `inventory_tags` and a lead's scope limit which homes it may show.
- **Lead scope** — a lead's chat limit: tags and/or one property. It narrows the agent and never widens it.
- **Property change** — a recorded change of a property's price, active flag or delivery, with its old and new value.
- **Availability** — the account's weekly open slots (weekday, local start/end, IANA timezone) that appointments must fit inside; the default calendar's hours, a named calendar keeps its own.
- **Availability slot** — one weekly open window in the account's availability; appointments must fit inside it.
- **Owner** — the person or company that owns a property (propietario). An owner is not an account. (planned, phase 1)
- **Property** — one inventory row with kind `terrain | house | building | unit | development`, a nullable parent (see [domains/properties.md](domains/properties.md) for the parent rules) and an active flag: an inactive property never reaches search, rollups or the assistant.
- **Development** — a container for a horizontal or mixed project; parent of houses, terrains, units or buildings; never has a parent; may belong to a [project](#project).
- **Project** — the top grouping above developments: a named commercial umbrella with a description and developer name over root properties (developments, buildings, houses, terrains). Never holds units directly.
- **Use** — the closed use of a property: `residential | commercial | industrial | mixed | agricultural | tourist`.
- **Subtype** — the closed form of a property within its kind; it never repeats a use value. A development has none.
- **Spec** — a characteristic of the property itself (unit scope).
- **Amenity** — a characteristic shared through the parent (group scope).
- **Spec catalog** — the closed list of spec keys with type and canonical unit.
- **Delivery** — stage (`ready | under_construction | presale`), date with its precision (`day | month | quarter | year`) and finish of a unit.
- **Financials** — the operations a property is offered under and its charges.
- **Property operation** — one `sale` (ownership transfer) or `rental` (use allowance) row under a property's financials; a rental carries a rental period and rental includes, a sale carries sale financing. One property can hold both. Its price may be on request instead of a number.
- **Charge** — a cost under a property's financials: kind (`maintenance_fee | property_tax | deposit | agency_fee`), amount, currency and period (`once | month | quarter | year`), optionally tied to the sale or the rental.
- **Rollup** — the read-time summary of a container's units: totals, availability and from-price.
- **Property card** — the compact, labeled property summary a search returns to the assistant.
- **Property brief** — the full, labeled property detail the assistant reads, including the first 10 media links without metadata; core builds it with privacy applied.
- **Tag** — a host-defined word on a property (`fractional`); a unit's effective tags include its ancestors'. Tags are never in the card or the brief.
- **Inventory scope** — the homes one chat may read: its agent tags, its chat tags and at most one home with its units; empty means every home.
- **Property change** — one recorded change of a price, the active flag or delivery, read back to the chat folded to its net change.
- **Metadata** — the host-owned JSON object on a lead, property, project, zone, activity, message or account; Temari stores and returns it and never reads it.
- **Ref** — the host's identity of an entity: `ref_source` (the host app or channel name) plus `ref_id` (its id there), both or neither.
- **External ref** — for leads, the history row of every source that sent the lead (`lead_external_refs`); properties no longer have external refs.
- **Location** — a property's coordinates (search key, never sent to the assistant), its state, city and neighborhood place names and one free-text address with a private flag.
- **Place** — a named area stored on a property as state, city or neighborhood; public even when the address is private.
- **Zone** — an account-owned location alias or group of places: a name, aliases and members `{ state?, city?, neighborhood? }` matched against effective property places; resolved in property search before place names.
- **Knowledge note** — account-written plain-text note (title, body and topic `general` | `complaint` | `legal`, default `general`) the assistant searches with `knowledge_search` for answers; tenant-scoped, no files or embeddings.

## Messaging

- **Channel** — how the assistant writes: `chat | email | voice`. `chat` without a service is the conversation Temari owns; the rest are host-carried.
- **Service** — the host's own name for the app that carries a message (trimmed slug `^[a-z0-9][a-z0-9_-]{0,39}$`), optional on input and nullable in outputs and events. Temari stores and returns it and never branches on its value; every channel + service pair except `chat` without a service needs an address or stored route.
- **Session** — the single [Conversation](#) a lead has. Transport differences (body cap, async delivery, provider thread) live in its `meta`, never in agent logic.
- **Lead contact** — a phone or email on a lead, unique per account and normalized value, with one primary of each kind.
- **Lead inquiry** — one inbound arrival appended to a lead, carrying source, `ref_source`, `ref_id`, `metadata`, the optional inbound record and any conflict lead ids.
- **Conflict lead** — another lead whose contacts matched the same inquiry; the phone match wins and the conflict is recorded on the inquiry.
- **Opt-out intent** — an open baja request on a lead, closed only by `lead.opt_out` or `lead.opt_out_resolve`.
- **Conversation** — the session between one lead and the account: one row per lead, channel, service plus transport metadata.
- **Message** — one inbound or outbound item in a conversation. It carries the host's [Ref](#ref) for dedup.
- **Message category** — why our code sent an outbound message: `first_contact | reply | follow_up | visit_reminder | rebook | handoff | email`, or null for a human send, an inbound or a logged message; set from the run purpose, never by the model or the caller, and carried on message events and `lead.messages` so the host picks its template.
- **Reply to** — the message an inbound or outbound answers, as the host names it: a Temari `message_id` or its ref pair, with optional quoted text. Stored in `meta.reply_to`, resolved at read time, never a trigger for a run.
- **Version** — one text of a message: `body` is the newest, `versions` holds the replaced ones oldest first; the version number is the older texts plus one.
- **Deleted message** — a message the host marked deleted with `message.delete` (`deleted_at` set once): its text stays stored and readable, the assistant keeps it as context marked `[eliminado por el lead]` or `[eliminado]` and never answers, quotes or counts it as the lead's words.
- **Reaction** — the lead's emoji set on one message (`message.react`), always the full current set; an empty set clears it. A reaction never starts a reply or counts as a yes.
- **Logged message** — a past message the host already sent or received outside this API, recorded with `message.log` as assistant context only (`logged = true`): no event, reply, stage move, route or send-window change, and the model reads it marked `[registrado por el corredor, fecha, service ?? channel]`.
- **Media link** — a link to media the host owns, `{ type: image|video|audio|web_page|file, url (≤2000; lead messages accept http or https, property media and outgoing links https only), text? (≤4000), metadata? (≤2 KB) }`, up to 10 per message and 50 per property. The worker may read a lead's voice note or photo once from its link to save its words in `text` when the slot is bound; Temari never stores the file. A link that already has `text` is never opened. The assistant sees type, text and url as text markers after the body (`[imagen: …]`, `[video: …]`, `[audio: …]`, `[página web: …]`, `[archivo: …]`, or `[<type> sin descripción: <url>]`), never metadata.
- **Logged call** — a past phone call the host already had with a lead, recorded with `call.log` as an activity (`kind = call`, `status = done`) with direction, optional duration, who made it and a note: assistant context only, no event, stage move or assistant-state change.
- **Session memory** — short text fragments stored by callers of `conversation.remember`; the [Lead card](#lead-card) shows the newest five under `notas`, and the assistant run no longer compacts qualification or state into them.
- **Compaction** — the removed automatic step that rewrote finished turns into session memory fragments; current facts now come from the [Lead card](#lead-card).
- **Hint** — the optional read of the last lead message in `<lead_data>`: estimated topics from the decision model and pointers to the active homes the visible chat points to; it never triggers an action.
- **Assistant state** — orthogonal to lead stage: `active | paused | handoff | opted_out`. Never merge it into the funnel stage; `lead.opt_in` is the only exit from `opted_out`.
- **Assistant config** — a versioned set of closed knobs (goal, tone, required fields, handoff triggers, pace, scheduling and offers presets, opener, offer scope, after handoff, agent name, presentation, handoff message mode and text) that one assistant run reads. Each save is a new version; overwrite is the discouraged exception. Panel words: "Configuración del asistente", "Versión", "Activa", "En prueba".
- **Agent name** — the assistant's name for one conversation: the lead's `agent_name` override from `lead.ingest` wins over the pinned config's `agent_name` knob (default null).
- **Opener** — the assistant knob (`assistant | lead`, default `assistant`) choosing who opens the conversation: the assistant greets on ingestion or waits for the lead's first message.
- **Offer scope** — the assistant knob (`inventory | listing`, default `inventory`) that decides what the assistant does when the lead says the property is not for them: `inventory` searches other matching properties before `discard`, `listing` stays on the host context listing and closes politely with `discard`.
- **Host context** — the optional free text a host sends on `lead.ingest` (listing, price, URL, what the visitor saw), stored on the lead as latest-wins data for the assistant and never returned by public events.
- **Turn budget** — the pace preset's 24-hour assistant reply ceiling (`compact` 10, `standard` 20, `extended` 40); reaching it hands the lead off with reason `turn budget` in the same run.
- **Handoff message** — the optional fixed `handoff_message` text sent through `message.reply` with a `lead.handoff`; `handoff_message_mode` is `off | budget | always`, where `budget` sends only on reason `turn budget` and `always` on every assistant handoff. Operator and api_key handoffs never send it. When it goes out for a reply run that would otherwise hand off without an answer, it takes the place of the fixed fallback line `Un agente te contactará.`.
- **Playbook** — a name on assistant config versions (slug `^[a-z0-9_]{1,40}$`, default `default`); each playbook has its own active set, and `default` is the account's base behavior. Panel word: "Playbook".
- **Active set** — the assistant config versions of one [playbook](#playbook) currently serving new conversations: one or more, split evenly by round-robin. Only `assistant_config.set_active` changes it.
- **Pin** — the assistant config version a conversation was created with. A pin never moves on its own; only a manual repin, an overwrite or a playbook switch on `lead.ingest` moves it.
- **Cutover** — the moment a conversation starts running on a different assistant config version; `conversations.context_from` marks it, and the model reads only messages after it plus the [Lead card](#lead-card) and its notes.
- **Preset** — a named bundle of values for one assistant knob (`pace`, `scheduling`, `follow_up`, `offers`), defined as constants in the contracts; a nullable custom knob (`pace_custom`, `notice_minutes`, `follow_up_custom`) overrides it when set and null returns to the preset.
- **Assistant run** — one fenced execution of the assistant for a lead, from an event trigger to lease release.
- **Assistant lease** — a fenced per-lead claim held for one run, expiring by TTL; release is checked against the run id.
- **Handoff** — the assistant stops and a human owns the conversation; the session may keep [Listening](#listening) without writing to the lead. A human reply or email to an `active` lead also hands off automatically (reason `human replied`) when the account's `human_reply` is `stop_assistant` (default), while `require_stop` refuses that send with `assistant_active`; `message.log`, `message.delivery` and `message.receive` never hand off. `lead.assistant_resume` returns the lead to `active` and answers an unanswered newest inbound once; a `no_show` outcome also returns a handoff lead to `active` for its rebook run with `assistant_resumed` cause `no_show`.
- **Listening** — the `conversations.listening` flag, meaningful only while the lead is in `handoff`: the `after_handoff` knob (`listen | off`, default `listen`) is copied into it on handoff, `conversation.listen_set` overrides one session, and each eligible lead message makes one model call (purpose `listen`) that may move or cancel a visit in one transaction with the fixed `reply` text and alert the human, never writing its own words to the lead; `after_handoff: off` stops those calls.
- **Handoff note** — the newest note (trimmed 1–1000) from `lead.handoff`, stored on `conversations.handoff_note` / `handoff_note_at` and returned by `lead.get` only while the lead's assistant state is `handoff`; the next handoff replaces it or clears it when it carries no note, and an assistant repeat while already in `handoff` emits `temari.lead.handed_off.v1` with `repeat: true` and carries the note.
- **Conversation tag** — `complaint | legal | broker | seller` on a conversation (`conversations.tags`): a service complaint, a legal matter, an agent or broker offering services or looking for clients, an owner who wants to sell or rent out their own property. A tag never ends the turn, hands off or stops the bot; a lead can hold several. Set by `conversation.tag` (assistant, api_key or operator; idempotent) and cleared by `conversation.untag` (api_key or operator); returned by `lead.get` and carried on `temari.lead.handed_off.v1`.
- **Handoff trigger** — a reason the assistant hands the lead to a human: the base triggers (asks for a person, financial advice, visit booked) plus the config's `handoff_on` values `price_negotiation | financing | complaint | legal` (default none).
- **Follow-up** — an assistant message sent after the lead did not answer the assistant's last message; a chain of them runs on the account's follow-up preset and ends in a handoff.
- **Response timezone** — the IANA zone the assistant reads and writes hours in for one chat: the chat's `timezone`, else the agent's `timezone` knob, else its calendar's zone, else the account's. Availability and visit capacity still use the calendar's own zone.
- **Quiet hours** — the optional gate on proactive sends (`quiet_hours`: start, end, optional IANA `timezone`); the held window is [start, end) local and may wrap midnight; null means no gate, so the agent works 24/7; first contact, follow-ups, rebook and visit reminders wait for the window end, replies to an inbound never do. A calendar's weekly hours are not quiet hours: they never hold a message.
- **First contact** (Primer contacto) — the assistant's opening message to a new lead; the per-account setting `auto | off` (default `off`) permits it, and `lead.ingest` can override per lead with `first_contact`. Replies to an inbound always run.
- **Unbacked claim** — assistant reply text stating an action (booked, handed off, sent, opted out) that no successful tool call of the same run performed, or a money amount that no source number of the run backs.
- **Template** — a provider-approved message, needed on WhatsApp outside the 24h window.
- **Template variable** — `{{agent.name}}`, `{{account.name}}` and `{{lead.name}}`; `handoff_message` accepts all three, while `presentation` accepts only `{{agent.name}}` and `{{account.name}}` because it renders into the system prompt where lead text never goes; an unknown variable is rejected on save, a missing value renders empty, and leftover doubled spaces and a leading comma are collapsed.

## Plumbing

- **Account secret** — an account-owned credential (model key, provider token, endpoint base URL) stored encrypted under `SECRETS_KEY`, keyed by provider (`openai | anthropic | openai_compatible`) and label. Reads return only `last4`, version, rotation time and non-secret metadata.
- **Model slot** — a named app purpose (`chat | images | audio | transcripts`) bound to one account secret and one model id. A run resolves its slot at start; one secret can back several slots.
- **Command** — a named, validated request to change state (for example `lead.contact`, `deal.advance`). It is the only write path for UI, API, MCP and assistant alike.
- **Event** — an immutable fact emitted by a command (for example `lead.stage_changed`). It uses the standard envelope (CloudEvents-shaped) and is written to the outbox in the command's transaction.
- **Outbox** — the database table of pending events and side effects. A worker drains it with `FOR UPDATE SKIP LOCKED`.
- **Lane** — a queue key on an outbox row (`ingest:<connection_id>`, `webhook:<subscription_id>`); a null lane is the default, with no breaker.
- **Circuit breaker** — a per-lane guard with states `closed | open | half_open`: after 5 consecutive retryable failures it stops claiming the lane's rows.
- **Probe** — one row claimed from an open lane after cooldown to test recovery; success closes the lane, failure reopens it with a doubled cooldown.
- **Subscription** — a consumer of events: webhook, notifier or assistant trigger.
- **Webhook subscription** — an account's registered HTTPS endpoint for a chosen set of public events, with a delivery secret shown once.
- **Host MCP server** — an account's registered external MCP endpoint (name, URL, optional encrypted bearer key, optional tool allowlist, active or inactive) whose tools the assistant may call.
- **Source** — where a lead came from: `csv | api | manual` (LeadSource). Connections use `csv | api` only; every vendor source and every conversation channel was removed.
- **Connection** — one account's link for `csv` or `api`, the tenant boundary for inbound records; it never carries a channel.
- **Simulated channel** — an account connection that lets an operator reply as a reserved test lead, gated by identity rather than by an environment flag.
- **Inbound record** — a raw payload stored verbatim before any mapping, deduplicated by the provider dedup key per connection (a canonical payload hash is the fallback when no key is supplied); states `received → transformed → loaded`, or `blocked` at the failed phase, where replay resumes.
- **ETL phase** — one of `extract | transform | load`; the record carries the phase that failed so replay resumes there.
- **Quarantined inbound** — an unparseable body kept encrypted under `SECRETS_KEY`, deduped by body hash and readable only by the platform operator; it has no `account_id` because the account is unknown until the body parses.
- **Mapping** — a per-account declarative transform from an inbound record to a command. CSV mappings are saved per account (`csv_mappings`) and applied to one target kind; other sources use the built-in default mapper.
- **Token usage** — per-account daily (UTC) total of model input and output tokens; no prompt or reply text is stored.
- **Usage summary** — account-scoped view of token usage over at most 90 days by UTC day, with period totals.
- **Idempotency key** — a retry key scoped to an account and command; webhook fan-out uses `webhook.fanout:<event id>`.
- **Adapter** — CSV mapping at the edge. No transport or vendor connector ships; the host owns every channel and service. Deleting an adapter must not need a data migration.

## Vocabulary

- **Vocabulary** — the per-locale labels and aliases of catalog keys; see [domains/vocabulary.md](domains/vocabulary.md).
- **Vocabulary locale** — `en | en-GB | es-MX | es-ES`.
- **Vocabulary override** — an account's own label, plural and aliases for one key in one locale.

## Market words (UI copy, never identifiers)

| Concept | MX | ES |
| --- | --- | --- |
| Bedrooms | recámaras | habitaciones |
| Neighborhood | colonia | barrio |
| Pool | alberca | piscina |
| Apartment | departamento | piso |
