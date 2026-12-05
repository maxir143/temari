# Glossary

This file is the only place where terms are defined. Other docs link here and do not redefine terms. Every entry is one line.

## Tenancy

- **Account** — the tenant: a brokerage or an independent agent. Every business row carries `account_id`.
- **User** — a person who logs into an account. One user can belong to several accounts through a membership with a role (`owner | admin | agent`).
- **API key** — a credential scoped to one account. Its rights are its grants intersected with the creator's current rights.
- **Session** — a short-lived API key for the panel, held in the `tmr_session` httpOnly cookie and trusted only with an allowlisted Origin.
- **Waitlist entry** — an email that records interest, from the landing form or from a login attempt that the signup allowlist refuses; it has no effect on who can create a User.
- **Actor** — whoever issued a command: `user | assistant | api_key | system | integration`. It is stamped on every event.

## CRM

- **Lead** — a person in the lead funnel of one account. Leads are deduplicated per account by normalized phone (E.164) and email.
- **Lead stage** — `new → contacted → appointment`, plus `trash`. Trash is a stage with a required reason, and a trashed lead can be reopened.
- **Panel words** — stages `new | contacted | appointment | trash` are Nuevo, Contactado, Cita, Descartado; assistant states `active | paused | handoff | opted_out` are Asistente activo, En pausa, Con humano, Dio de baja.
- **Deal** — a commercial opportunity that links a lead to a property. Created when a lead moves past appointment.
- **Deal stage** — `proposal → legal → win | lost`. `lost` requires a reason. `win` and `lost` are terminal.
- **Activity** — a scheduled or logged item on a lead or deal: `call | appointment | notification`. In the original brief this was called an "event". It was renamed so that "event" can keep its meaning below.
- **Availability** — an agent's weekly open slots (weekday, local start/end, IANA timezone) that appointments must fit inside.
- **Owner** — the person or company that owns a property (propietario). An owner is not a user.
- **Property** — one sellable or rentable unit with a simple status (`draft | available | reserved | closed`). Marketplace-only concepts such as containers, units and publish gates are excluded.
- **Location** — a canonical place in a tree `country → state → city → neighborhood`. MX uses estado / municipio / colonia; ES uses comunidad / provincia / municipio / barrio.

## Messaging

- **Channel** — a transport for conversations: `whatsapp | email | sms | telegram` (`imessage` deferred).
- **Conversation** — the thread between one lead and the account on one channel.
- **Message** — one inbound or outbound item in a conversation. It carries the provider's message ID for dedup.
- **Assistant state** — orthogonal to lead stage: `active | paused | handoff | opted_out`. Never merge it into the funnel stage.
- **Assistant run** — one fenced execution of the assistant for a lead, from an event trigger to lease release.
- **Handoff** — the assistant stops and a human owns the conversation. Only a human command resumes the assistant.
- **Template** — a provider-approved message, needed on WhatsApp outside the 24h window.

## Plumbing

- **Account secret** — an account-owned credential (model key, provider token) stored encrypted under `SECRETS_KEY`. Reads return only `last4`, version, rotation time and non-secret metadata.
- **Model slot** — a named app purpose (`chat | images | audio | transcripts`) bound to one account secret and one model id. A run resolves its slot at start; one secret can back several slots.
- **Command** — a named, validated request to change state (for example `lead.contact`, `deal.advance`). It is the only write path for UI, API, MCP and assistant alike.
- **Event** — an immutable fact emitted by a command (for example `lead.stage_changed`). It uses the standard envelope (CloudEvents-shaped) and is written to the outbox in the command's transaction.
- **Outbox** — the database table of pending events and side effects. A worker drains it with `FOR UPDATE SKIP LOCKED`.
- **Subscription** — a consumer of events: webhook, channel sender, notifier or assistant trigger.
- **Webhook subscription** — an account's registered HTTPS endpoint for a chosen set of public events, with a delivery secret shown once.
- **Source** — an inbound integration: `meta_lead_ads | google_ads | portal_email | csv | api | easybroker`.
- **Inbound record** — a raw payload stored verbatim before any mapping, deduplicated by hash.
- **Mapping** — a per-account declarative transform from an inbound record to a command. Temari ships a default mapping for each source.
- **Adapter** — vendor-specific code at the edge (channel provider, source, portal). Deleting an adapter must not need a data migration.

## Market words (UI copy, never identifiers)

| Concept | MX | ES |
| --- | --- | --- |
| Bedrooms | recámaras | habitaciones |
| Neighborhood | colonia | barrio |
| Pool | alberca | piscina |
| Apartment | departamento | piso |
