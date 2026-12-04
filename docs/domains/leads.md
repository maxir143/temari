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
- **An invalid contact set is rejected, not stored as a contactless Lead** — a Lead without a reachable contact cannot move the first-contact metric.
- **Lead search uses trigram GIN indexes on name and contact value** — `ILIKE '%q%'` cannot use a btree.

## Decisions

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
