# Leads

Terms are defined in [glossary](../glossary.md).

## Purpose

One [Lead](../glossary.md) per [Account](../glossary.md), found by any of its phone numbers or emails.

## Rules

- **A Lead has many contacts, each with a kind, a normalized value and a label** — one contact per column cannot represent work and personal details from different Sources.
- **Contacts are normalized once at ingestion** — dedup and later channel delivery both depend on the same E.164 value.
- **MX numbers with the legacy `+521` prefix are repaired to E.164** — otherwise one person is stored twice under two dialing conventions.
- **Emails are trimmed and lowercased before storage** — providers send the same address with different casing.
- **A contact is unique per Account and normalized value, with one primary of each kind** — the uniqueness rule is the dedup rule.
- **Any matching phone or email makes the inquiry a reinquiry** — the same person arriving through another Source is not a new Lead.
- **When a phone and an email match different Leads, the phone wins and the conflict is recorded** — a number is a stronger identity signal than an address a person can change.
- **A reinquiry appends an inquiry only; it does not rewrite Lead fields or contacts** — filling or replacing details later needs its own explicit Command.
- **Lead stage and assistant state stay separate fields** — a person can be contacted while the assistant is paused or handed off.
- **A vendor's contact status stays in attributes, not in lead stage** — statuses are account-specific labels; only guarded stage transitions move the funnel.
- **An invalid contact set is rejected, not stored as a contactless Lead** — a Lead without a reachable contact cannot move the first-contact metric.
- **`lead.ingest` accepts at most 10 contacts** — why: TODO(owner).
- **A Lead external ref is unique per Account, source and external id** — a host's ids identify one Lead, and two hosts can reuse the same id.
- **An existing external ref wins over a contact match** — the host already named the Lead its id refers to, even when contacts match another Lead.
- **A contact-matched inquiry attaches its external ref, and a new Lead attaches its own** — the host can find by its id every Lead it ingested.
- **`lead.ingest` external source is free text of at most 60 characters, not `LeadSource`, and external id at most 200** — `source` names the host app, and `source_ref` stays the inquiry ref.
- **`lead.ingest` accepts an optional `context` of trimmed 1–4000 characters: free text from the host (listing, price, URL, what the visitor saw), stored on the lead as data** — the assistant starts with the listing facts, and one field covers every host portal without a rigid schema.
- **A reinquiry with `context` replaces the stored context; omitting it keeps the stored value** — latest host context wins, like `reply_until`, so a host can send it on every inquiry or only when it changes.
- **Host context is never returned by public events** — it is internal assistant input, and the host already knows what it sent.
- **`lead.get` takes exactly one of `lead_id` or external `{ source, external_id }`; `lead.list` filters by `external_source`, and `external_id` requires it** — host lookups use the host's own ids.
- **Invalid contacts are skipped; the call is rejected only when none remain** — a Lead without a reachable contact cannot move the first-contact metric.
- **Lead search uses trigram GIN indexes on name and contact value** — `ILIKE '%q%'` cannot use a btree.
- **Qualification stores catalog keys (operation, kind, subtype, use, minimum bedrooms and bathrooms) next to the lead's own words** — matching needs keys; the lead's words stay for humans. Zone stays text until place search exists.

## Lead stage

- **Lead stage is a guarded machine with one transition table and one transition function** — axia copied transition logic four times and the states drifted.
- **The only moves are new→contacted, new|contacted→appointment, new|contacted|appointment→trash, new|contacted|appointment→discarded, trash→new and discarded→new** — anything else is refused; a same-stage write emits nothing.
- **new→contacted comes from the first reply that reached the lead** — an `internal` reply is delivered on write, so `message.reply` moves it; an external reply moves it only when `message.delivery` records `sent` or `delivered`, because a queued or failed reply proves nothing. No separate command owns that move.
- **lead.trash requires a non-empty reason of at most 500 characters and accepts user and api_key actors only** — a trash is a human decision, not an assistant one.
- **lead.discard requires a non-empty reason of at most 500 characters and accepts assistant, user and api_key actors** — an AI discard is a signal that the offered property is not a match; a person may discard too, and the reason records why.
- **discarded and trash are separate stages: an AI discard is a signal, a trash is a human decision** — hosts can act on a discard without conflating it with a human removing the lead, and a trashed lead is never silently produced by the assistant.
- **`message.receive` refuses a `trash` lead and accepts a `discarded` one, storing the inbound and emitting `temari.message.received.v1`; the assistant stays silent on a discarded lead because runs skip discarded leads** — an AI discard is a signal and the lead may come back, so the host reads the message and decides to reopen; a trash is a human decision.
- **lead.reopen accepts user and api_key actors only and returns a trashed or discarded lead to new** — reopening is a human decision too.
- **Every stage change emits `temari.lead.stage_changed.v1` with `{ lead_id, from, to, reason? }` in the same transaction** — funnel consumers and metrics read stage changes from events.
- **Booking on a trashed or discarded lead is refused; reopen it first** — a lead moved out of the funnel must not get a visit on an agent's calendar without a human decision.
- **Sending on a later stage does not move it back** — a message is not a funnel step.
- **A trashed or discarded lead gets no automated sends; human sends still work** — trashing or discarding a lead stops the assistant without merging stage into assistant state (D4).
- **Trashing or discarding does not change assistant state** — D4 keeps stage and assistant state separate.

## Decisions

### Guarded lead stage

- **Problem:** stage writes lived inline in handlers, with no single rule for which moves are legal and no event for the funnel.
- **Choice:** keep transitions in one config and apply them through one function that writes the stage and emits `temari.lead.stage_changed.v1` in the caller's transaction.
- **Keep aligned:** [stage config](../../packages/core/src/leads/stage.ts), [lead commands](../../packages/contracts/src/commands/lead.ts), [lead events](../../packages/contracts/src/events/lead.ts), [booking handler](../../packages/core/src/commands/appointment-book.ts).

### Many contacts, any-contact dedup

- **Problem:** the same person arrives as a Google Ads phone, a Meta email and a CSV row with both.
- **Choice:** store normalized contacts on the Lead and match inquiries against all of them per Account.
- **Keep aligned:** [lead.ingest contract](../../packages/contracts/src/commands/lead.ts), [ingestion events](../../packages/contracts/src/events/lead.ts), [ingest handler](../../packages/core/src/leads/ingest.ts), [schema](../../packages/core/src/db/schema.ts).

### Normalize at the boundary

- **Problem:** MX legacy prefixes and email casing defeat equality checks in every downstream consumer.
- **Choice:** normalize through one helper at ingestion; keep the provider's original payload in the [Inbound record](../glossary.md) instead.
- **Keep aligned:** [normalization](../../packages/core/src/leads/normalize.ts), [Email contract](../../packages/contracts/src/common.ts), [contact schema](../../packages/core/src/db/schema.ts).

### Reinquiry is append-only

- **Problem:** a second inquiry must be observable without overwriting what the first one recorded.
- **Choice:** append a `lead_inquiries` row and emit `temari.lead.reinquired.v1`; a new Lead emits `temari.lead.ingested.v1` instead.
- **Keep aligned:** [events](../../packages/contracts/src/events/lead.ts), [ingest handler](../../packages/core/src/leads/ingest.ts), [schema](../../packages/core/src/db/schema.ts).
