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
- **On `append`, a reinquiry adds an inquiry only; it does not rewrite Lead fields or contacts** — filling or replacing details later needs `fill_blanks` or `overwrite`.
- **Lead stage and assistant state stay separate fields** — a person can be contacted while the assistant is paused or handed off.
- **A vendor's contact status stays in `metadata`, not in lead stage** — statuses are account-specific labels; only guarded stage transitions move the funnel.
- **An invalid contact set is rejected, not stored as a contactless Lead** — a Lead without a reachable contact cannot move the first-contact metric.
- **`lead.ingest` accepts at most 10 contacts** — why: TODO(owner).
- **A Lead ref is not unique: contact dedupe decides the Lead, and every source stays in `lead_external_refs`** — one person stays one Lead across sources.
- **An existing ref lookup wins over a contact match** — the host already named the Lead its ref refers to, even when contacts match another Lead.
- **An inquiry's ref is recorded on the inquiry and in `lead_external_refs`; the Lead's own ref follows the account's `lead_ref_policy`** — the host can find by its ref every Lead it ingested.
- **`lead.ingest` `ref_source` is free text of at most 60 characters, not `LeadSource`, and `ref_id` at most 200** — `ref_source` names the host app, `ref_id` its id there.
- **`lead.get` takes exactly one of `lead_id` or `ref_source` + `ref_id`; `lead.list` filters by `ref_source`, and `ref_id` requires it** — host lookups use the host's own ids.
- **A lead's ref follows the account `lead_ref_policy`: `first` (default) keeps the source that created the lead, `latest` takes the last ingest's ref** — one host may own the lead, another may want the latest touch.
- **`lead.ingest` `on_duplicate` is `append` (default: add an inquiry, change no lead field), `fill_blanks` (fill only empty lead fields) or `overwrite` (replace them)** — the host picks the intent per call.
- **`lead.ingest` accepts an optional `context` of trimmed 1–4000 characters: free text from the host (listing, price, URL, what the visitor saw), stored on the lead as data** — the assistant starts with the listing facts, and one field covers every host portal without a rigid schema.
- **A reinquiry with `context` replaces the stored context; omitting it keeps the stored value** — latest host context wins, like `reply_until`, so a host can send it on every inquiry or only when it changes.
- **`lead.ingest` accepts an optional `playbook` slug; the Lead stores it (`null` means `default`) and `lead.get` returns it (`default` when stored null)** — the host picks the assistant behavior for the thread's entry point, and callers see the lead's current playbook.
- **`lead.ingest` accepts an optional `property` (`{ property_id }` or `{ ref_source, ref_id }`) resolved to an existing Property of the Account; unknown → validation error `property not found`, stored as `leads.anchor_property_id`, set on create and on a match when given, absent on re-ingest leaves it unchanged, and `lead.get` returns `anchor_property_id`** — the host anchors the thread to the listing the visitor saw, and callers see which property the lead is anchored to.
- **Host context is never returned by public events** — it is internal assistant input, and the host already knows what it sent.
- **Invalid contacts are skipped; the call is rejected only when none remain** — a Lead without a reachable contact cannot move the first-contact metric.
- **`lead.ingest` accepts an optional `first_contact` boolean override and carries it on `temari.lead.ingested.v1`; `true` forces first contact, `false` blocks it, absent follows the account's [First contact](../glossary.md) setting (default `off`)** — the host can decide per lead without changing the account default, and CSV leads still never trigger a first contact.
- **Lead search uses trigram GIN indexes on name and contact value** — `ILIKE '%q%'` cannot use a btree.
- **Qualification is internal typed data (`leads.qualification`) with catalog keys (operation, kind, subtype, use, minimum bedrooms and bathrooms) next to the lead's own words, written only by `lead.qualify`** — matching needs keys; the lead's words stay for humans. Zone stays text until place search exists.

## Lead stage

- **Lead stage is a guarded machine with one transition table and one transition function** — axia copied transition logic four times and the states drifted.
- **The only moves are new→contacted, new|contacted→appointment, new|contacted|appointment→trash, new|contacted|appointment→discarded, trash→new and discarded→new** — anything else is refused; a same-stage write emits nothing.
- **new→contacted comes from the first reply that reached the lead** — every reply queues; only `message.delivery` recording `sent` or `delivered` moves it, because a queued or failed reply proves nothing. No separate command owns that move.
- **lead.trash requires a non-empty reason of at most 500 characters and accepts `api_key` and `operator` actors only** — a trash is a human decision, not an assistant one.
- **lead.discard requires a non-empty reason of at most 500 characters and accepts `assistant`, `api_key` and `operator` actors** — an AI discard is a signal that the offered property is not a match; a person may discard too, and the reason records why.
- **discarded and trash are separate stages: an AI discard is a signal, a trash is a human decision** — hosts can act on a discard without conflating it with a human removing the lead, and a trashed lead is never silently produced by the assistant.
- **`message.receive` refuses a `trash` lead and accepts a `discarded` one, storing the inbound and emitting `temari.message.received.v1`; the assistant stays silent on a discarded lead because runs skip discarded leads** — an AI discard is a signal and the lead may come back, so the host reads the message and decides to reopen; a trash is a human decision.
- **lead.reopen accepts `api_key` and `operator` actors only and returns a trashed or discarded lead to new** — reopening is a human decision too.
- **Every stage change emits `temari.lead.stage_changed.v1` with `{ lead_id, ref_source, ref_id, from, to, reason? }` (refs null when absent) in the same transaction** — funnel consumers and metrics read stage changes from events, and hosts can match them by their own id.
- **Booking on a trashed or discarded lead is refused; reopen it first** — a lead moved out of the funnel must not get a visit on the account calendar without a human decision.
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
