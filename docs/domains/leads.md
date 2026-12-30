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
- **`lead.contact_save { lead_id, name?, email? }` accepts `api_key`, `operator` and `assistant` with scope `leads:write` and at least one field** — the assistant and hosts save a contact the lead gave without a separate edit path, and phone stays out of scope.
- **`lead.contact_save` fills a blank name only and keeps a different existing name as `kept`, adds a new email as a contact primary only when the lead has no email, and answers `unchanged` for a repeated value** — the lead's words update the CRM without overwriting a name a person already recorded.
- **`lead.contact_save` normalizes email like `lead.ingest` and refuses an email held by another lead of the account with stable reason `contact_taken`, writing nothing, name included** — contacts stay unique per account and a chat never merges or reveals another lead.
- **An assistant edit correction replaces only the stored value the edited text held** — the edit run passes `contactCorrection` (internal, never in the contract): a stored name or email that the old text held as whole words, and the new text does not, is replaced by the new value (an email keeps its primary flag); any other stored value is kept, so a name a person recorded is never overwritten by a chat, and a corrected email held by another lead is still refused with `contact_taken`. — why: a fixed typo must not leave the wrong name or email as the saved one.
- **`lead.contact_save` emits `temari.lead.contact_saved.v1` with `lead_id`, refs and the changed `name` and `email` (null when unchanged), and emits nothing when nothing changed** — hosts sync captured contacts once from the outbox.
- **The assistant may call `lead.contact_save` only while the lead is `active` or `handoff` and its stage is not `trash` or `discarded`** — opt-out, pause, trash and discard refuse assistant writes like `appointment.update`.
- **`lead.interest_save { lead_id, property_id, kind: 'interested' | 'offered' }` accepts `api_key`, `operator` and `assistant` with scope `leads:write`, sets that kind's time to now and keeps the other; the property must belong to the account (`property not found`), and both times can be set because there is no status column** — the lead shows interest and is offered a home independently, while visits stay in activities.
- **`lead.interest_save` is idempotent and emits no event** — interests are internal assistant memory recomputed into the lead card, not a host-synced fact; repeated saves only refresh a time.
- **The assistant may call `lead.interest_save` only while the lead is `active` or `handoff` and its stage is not `trash` or `discarded`** — opt-out, pause, trash and discard refuse assistant writes like `lead.contact_save`.
- **`lead.question_save { lead_id, message_id, property_id?, missing }` accepts `api_key`, `operator` and `assistant` with scope `leads:write`; `message_id` must be an inbound message of that lead (`message not found`) and `property_id` must belong to the account (`property not found`)** — the question points at the lead's own words, and a foreign message or home never joins a thread.
- **The assistant may call `lead.question_save` only while the lead is `active` or `handoff` and its stage is not `trash` or `discarded`** — the same gate as `lead.interest_save`, so an opted-out or paused lead is never promised a follow-up.
- **A repeated question (same lead, same property or both null, and same words) returns the stored id with `repeated`, writes nothing and emits nothing** — the assistant may re-ask for the same fact without a duplicate for the person to answer.
- **A handoff delivers the lead's unanswered questions it has not delivered yet, oldest first, and marks each with `handed_off_at`; a delivered question with no answer is not a repeat, so the same words save as a new question** — the person who takes the lead sees only what is new since the last handoff, and a question the lead asks again after that is new too.
- **A next question repeats an earlier one when at least 0.8 of its content words (4+ letters or digits, without a fixed es + en set of "we do not have it" and source words) appear in the earlier one, order matters; with no content word left, the folded texts must be equal** — a restated gap counts as the same, while a next question that adds a fact or names another home stays new, because losing a question costs more than one extra signal.
- **`lead.question_save` emits `temari.lead.question_saved.v1` with the lead refs, ids, `property_id` (null when absent) and `missing`** — hosts can route the open question to a person.
- **`lead.merge` moves open questions to the survivor** — the question stays with the thread the lead now belongs to.
- **`lead.get` returns the newest open questions, capped for the card, each with its `answer` and `answered_at` (both null until a person answers) and `handed_off_at` (null until a handoff delivers it)** — the panel and hosts see what a person still owes the lead and what they answered.
- **`lead.question_answer { question_id, answer }` (answer trimmed, 1–1000 characters) accepts `api_key` and `operator` only, with scope `leads:write`; an unknown question or another account's is `question not found`** — the assistant never answers its own question, and a person answers only the account's own rows.
- **A second answer replaces the first; the same text again answers `unchanged`, writes nothing and emits nothing** — a repeated submit must not announce the same answer twice.
- **`lead.question_answer` is allowed in every lead state and sends nothing to the lead** — the answer is internal context for the assistant, so a trashed or opted-out lead gets no message from it.
- **`lead.question_answer` emits `temari.lead.question_answered.v1` with the lead refs, ids and `property_id`, never the answer text** — hosts learn a question closed without copying the team's words into events.
- **An answer and its time are both null or both set** — a time without words, or words without a time, would show a question as answered with nothing behind it.
- **`lead.merge` moves answers with their questions** — the survivor keeps what the team already told the lead's thread.
- **`lead.log { lead_id, category, occurred_at, property_ids?, summary?, metadata?, ref? }` accepts `api_key` and `operator` with scope `leads:write` for any lead stage and any assistant state, requires at least one of `property_ids` (up to 20, unique) or `summary` (up to 300 chars), refuses `occurred_at` more than five minutes in the future, and emits no event, never changes the lead and never triggers a reply** — the log stores host-reported lead activity as context only; visits, calls and messages already have their own tables, and the host holds the tracking consent.
- **`lead.log` categories are `home_viewed | search | email_sent | email_clicked | email_opened | deal_won | deal_lost`, and every linked property must belong to the account** — one closed vocabulary keeps reads predictable, and `email_opened` is weak while `email_clicked` is stronger.
- **`lead.log` replays a repeated Ref per account returning the stored id with `created: false` and changing nothing** — host retries stay idempotent without duplicating context.
- **`lead.log_list { lead_id, category?, limit? }` (scope `leads:read`, newest first, default 20, max 50) returns each entry with its properties' name, public place and active flag; an unknown lead behaves like `lead.get`** — the assistant and hosts read the log without crossing accounts, and a private address never leaks.
- **`lead.merge` moves interests to the survivor and, on the same property, keeps the latest of each time** — merging two leads must not lose a linked home or regress a newer timestamp.
- **`lead.get` returns the 10 newest interests with property name, `interested_at` and `offered_at`** — hosts and the panel see which homes belong to a lead.
- **The assistant context holds the newest 5 interests ordered by the later of the two times (property, name, public place, active, interested, offered) and the newest 5 past visits with result `held | no_show | cancelled | unknown`** — the reply needs the case file in a few queries; a private address never leaks, following the same public place rule as mentioned homes.
- **Any matching phone or email makes the inquiry a reinquiry** — the same person arriving through another Source is not a new Lead.
- **When a phone and an email match different Leads, the phone wins and the conflict is recorded** — a number is a stronger identity signal than an address a person can change.
- **On `append`, a reinquiry adds an inquiry only; it does not rewrite Lead fields or contacts** — filling or replacing details later needs `fill_blanks` or `overwrite`.
- **Lead stage and assistant state stay separate fields** — a person can be contacted while the assistant is paused or handed off.
- **A vendor's contact status stays in `metadata`, not in lead stage** — statuses are account-specific labels; only guarded stage transitions move the funnel.
- **An invalid contact set is rejected, not stored as a contactless Lead** — a Lead without a reachable contact cannot move the first-contact metric.
- **`lead.ingest` accepts at most 10 contacts** — the cap bounds one write, so one broken feed cannot fill a lead's contact rows.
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
- **`lead.merge { lead_id, merged_lead_id }` accepts `api_key` and `operator` only with scope `leads:write` and keeps `lead_id` as the survivor** — the host picks which row and id survive, and the assistant never merges people.
- **Refused with a stable reason: the same lead, both leads holding a future scheduled visit, either lead having a live assistant run (retryable by the caller), or merged metadata over the 16 KB limit with no key dropped silently** — two visits or an in-flight run would be lost or duplicated, and oversized metadata must be refused before any write.
- **Survivor values win and blanks fill for name, context, agent name, playbook, anchor property, own ref, each qualification field and each metadata key** — merging must not overwrite what the host already recorded on the survivor while keeping the merged lead's details.
- **Contacts, inquiries, external refs, activities, inbound records, messages, memories and lead log entries move to the survivor; one primary contact of each kind stays and inquiry conflict lists rewrite the merged id** — nothing the merged lead held is lost and every contact kind keeps a single primary.
- **One session stays: survivor routes win per pair, missing pairs fill, tags join, and a pending opt-out request on either side stays** — the conversation remains one thread without losing a reachable route, a tag or a pending baja intent.
- **Assistant state takes the most restrictive of `opted_out`, `paused`, `handoff`, `active`; `reply_until` keeps the later date, null only when both are null; stage moves to the furthest through the guarded stage function only when both leads are `new | contacted | appointment`, otherwise the survivor keeps its stage** — consent and suppression must not weaken, and the funnel move uses the one guarded stage path so `stage_changed` is emitted.
- **`lead.merge` deletes the merged rows and maps the old id to the survivor in `lead_merges`; a chain is flattened and repeating the same merge succeeds with no event** — late messages, updates and triggers keep working on the old id.
- **`lead.merge` locks both leads in id order, then their sessions, never the account row; a command that loses a merge race replays once and lands on the survivor** — the lead locks serialize merge against other lead writers, and the replay keeps a late write from being lost to the deleted row.
- **`lead.purge { lead_id }` hard-deletes the lead for a data-deletion request, accepts `api_key` and `operator` only with scope `leads:write`, cannot be undone, and an unknown or other-account lead is `not_found`** — erasure must be real and must never reach another account.
- **Purge deletes the lead's conversation, messages, memories, questions, activities, contacts, inquiries, external refs, interests, lead log, merge mappings and every outbox event that names one of those ids, in any state; inbound records keep their row with the lead id cleared, and their payload, transformed data, load errors, reason and dedup key are cleared too** — the personal data goes while import counts stay right.
- **A purged lead's later assistant writes fail on the missing row and never recreate it** — a turn in flight must not undo the erasure.
- **One resolver maps an old lead id through `lead_merges` for every command, query and worker trigger carrying a top-level `lead_id`** — one rule keeps all entry points on the survivor, including queued events and visit reminders.
- **A follow-up chain of the merged lead goes stale under the existing newest-message check when the survivor's thread moved on, so only one chain sends** — the merged thread must not send on top of the survivor's own chain.
- **Qualification is internal typed data (`leads.qualification`) with catalog keys (operation, kind, subtype, use, minimum bedrooms and bathrooms) next to the lead's own words, written only by `lead.qualify`** — matching needs keys; the lead's words stay for humans. Zone stays text until place search exists.
- **`lead.ingest` takes `language` (kept when absent), `scope` (replaces the whole stored scope; `null` clears it; absent keeps it) and `qualification` (the lead.qualify rules, saved in the same transaction with its `temari.lead.qualified.v1` event)** — a new lead's first message already knows its language, scope and qualification.
- **A scope `property` resolves in the account like the anchor; an unknown or other-account property is `invalid_input`** — a scope on another account's home would leak that home.
- **`lead.ingest` `lead_waiting` is carried on `temari.lead.ingested.v1` like `first_contact`** — the host reports whether the lead is looking at the chat now. A waiting first contact under 10 minutes old may send in quiet hours. A returning lead (`created: false`) gets no first contact; the host then sends the visitor's text with `message.receive`, which is answered at any hour.
- **`lead.ingest` takes `timezone` (IANA; kept when absent, `null` clears it) and `lead.merge` keeps the survivor's, like `language`** — the zone the lead states is the lead's own fact, so it moves with the lead.
- **`lead.merge` keeps the survivor's `language` and `scope`; a survivor without one takes it from the merged lead, and a scope moves whole** — tags of one lead mixed with the home of the other would make a scope nobody asked for.

## Lead stage

- **Lead stage is a guarded machine with one transition table and one transition function** — copies of the same transition logic drift apart, and then the stages disagree.
- **The only moves are new→contacted, new|contacted→appointment, new|contacted|appointment→trash, new|contacted|appointment→discarded, trash→new and discarded→new** — anything else is refused; a same-stage write emits nothing.
- **new→contacted comes from the first reply that reached the lead** — every reply queues; only `message.delivery` recording `sent`, `delivered` or `read` moves it, because a queued or failed reply proves nothing. No separate command owns that move.
- **lead.trash requires a non-empty reason of at most 500 characters and accepts `api_key` and `operator` actors only** — a trash is a human decision, not an assistant one.
- **`lead.trash` is the way to take a lead out; it deletes nothing, all its data stays and `lead.reopen` brings it back** — data retention belongs to whoever deploys Temari.
- **lead.discard requires a non-empty reason of at most 500 characters and accepts `assistant`, `api_key` and `operator` actors** — an AI discard is a signal that the offered property is not a match; a person may discard too, and the reason records why.
- **discarded and trash are separate stages: an AI discard is a signal, a trash is a human decision** — hosts can act on a discard without conflating it with a human removing the lead, and a trashed lead is never silently produced by the assistant.
- **`message.receive` refuses a `trash` lead and accepts a `discarded` one, storing the inbound and emitting `temari.message.received.v1`; an assistant-discarded lead moves to `new` in the same transaction (its event after the message's) when it is `active`, has no opt-out requested or pending, and its newest stage move to `discarded` was the assistant's; any other discard stays closed** — a lead always gets an answer unless a person took over or asked to stop, while a person's discard is a decision the assistant must not undo; a transport retry changes nothing.
- **lead.reopen accepts `api_key` and `operator` actors only and returns a trashed or discarded lead to new** — a person's reopen is explicit; the assistant's own discard also reopens on the next inbound (see `message.receive`).
- **Every stage change emits `temari.lead.stage_changed.v1` with `{ lead_id, ref_source, ref_id, from, to, reason? }` (refs null when absent) in the same transaction** — funnel consumers and metrics read stage changes from events, and hosts can match them by their own id.
- **Booking on a trashed or discarded lead is refused; reopen it first (an assistant discard reopens on the next inbound)** — a lead moved out of the funnel must not get a visit on the account calendar without a decision.
- **Sending on a later stage does not move it back** — a message is not a funnel step.
- **A trashed or discarded lead gets no automated sends; human sends still work** — trashing or discarding a lead stops the assistant without merging stage into assistant state (D4).
- **Trashing or discarding does not change assistant state** — D4 keeps stage and assistant state separate.

## Stage transitions

Guarded moves only. The table is the whole list; a move not in it is refused. The diagram is in [model](../model.md#21-lead-stage).

| From | To | Command | Actor | Guard |
| --- | --- | --- | --- | --- |
| start | new | `lead.ingest` | api_key, operator; the CSV load (system) runs the same ingest | valid contact |
| new | contacted | `message.delivery` | api_key, operator | first receipt sent, delivered or read; not opted out |
| new, contacted | appointment | `appointment.book` | api_key, operator, assistant | assistant active if automated; host `force` bypasses availability and capacity |
| new, contacted, appointment | trash | `lead.trash` | api_key, operator | reason required |
| new, contacted, appointment | discarded | `lead.discard` | assistant, api_key, operator | reason required |
| trash | new | `lead.reopen` | api_key, operator | stage was trash |
| discarded | new | `lead.reopen` | api_key, operator | stage was discarded |
| discarded | new | `message.receive` | api_key, operator | last discard was the assistant's, lead active, no opt-out pending or requested |

`read` emits no event of its own. A same-stage write emits nothing.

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

### Lead merge

- **Problem:** a host that merges two leads leaves two people and two threads in Temari.
- **Choice:** `lead.merge` folds `merged_lead_id` into `lead_id`, moves every child row into the survivor session, deletes the merged lead and keeps `lead_merges` ids-only; one resolver rewrites top-level lead ids in commands, queries and worker triggers.
- **Keep aligned:** [lead command](../../packages/contracts/src/commands/lead.ts), [merged event](../../packages/contracts/src/events/lead.ts), [merge handler](../../packages/core/src/commands/lead-merge.ts), [resolver](../../packages/core/src/leads/merge.ts), [schema](../../packages/core/src/db/schema.ts).
