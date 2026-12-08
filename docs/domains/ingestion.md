# Ingestion

Terms are defined in [glossary](../glossary.md).

## Purpose

Move every inbound payload through the three [ETL phases](../glossary.md) — extract, transform, load — before trying to understand it, so a bad Mapping or a vendor outage cannot lose a [Lead](../glossary.md), and a load failure never repeats a vendor call.

## Rules

- **Extract stores the raw Inbound record verbatim before parsing for meaning** — a mapper or parser bug is fixable only if the original payload survives.
- **Only an authenticated body is quarantined** — storing unauthenticated bodies lets anyone who knows a connection id fill storage.
- **A body that fails to parse after its secret verifies is kept in the platform [quarantine](../glossary.md) and the provider gets a non-2xx answer** — the provider retries, and a parser bug stays visible instead of losing the lead.
- **The quarantine holds no `account_id`: the account is unknown until the body parses; it is encrypted and readable only by the platform operator** — the one documented exception to tenant rows.
- **Answer a webhook before doing vendor work** — providers time out and retry; the response must not wait on a slow upstream call.
- **Deduplicate by provider ID or payload hash, unique per connection** — providers retry, and a repeated webhook must not create another record or Event.
- **A payload hash uses canonical JSON, not raw `JSON.stringify`** — reordered object keys must not turn one provider retry into a second Inbound record.
- **Connections belong to one Account; Meta is connected per page and Google Ads per form** — one vendor app serves many Accounts, so tenant identity comes from the connection, not the app.
- **Verify the connection secret or signature before accepting a payload** — an open receiver is a free write path into another Account.
- **Transform runs in the worker from an Outbox Event, not in the request** — the mapping may need a vendor call and must not hold the webhook open.
- **A neutral transform carries either a lead or a property; load dispatches by shape** — inventory and people share one raw-first record without teaching core vendor field names.
- **Mappers live in adapters and turn the raw payload into a neutral shape stored on the record** — core sees neutral shapes and does not learn vendor field names.
- **A retryable vendor failure retries in the record's [lane](../glossary.md) with backoff** — a network blip must not become lost work, and one vendor must not burn unrelated events' attempts.
- **A paused lane loses nothing: rows wait unclaimed and resume in order** — no lead is lost while a vendor is down.
- **Load calls `lead.ingest` from the stored neutral lead and retries separately** — a load failure must never repeat the vendor call made in transform.
- **Record states are `received → transformed → loaded`, or `blocked` with the phase that failed and a reason; replay resumes at that phase** — a human can repair the mapping or load without asking the provider to resend.
- **A row an importer could not read is blocked through `inbound.skip`, not dropped** — a per-row failure is visible in the import panel long after the poll that logged it; a repeat skip updates the same record and its attempts.
- **Only a row that will never map is skipped; a transient detail failure fails its stream instead** — a blocked record keeps the raw row, not a mappable envelope, so replay would block again; a failed stream holds its watermark and retries the same row on the next poll.
- **Inventory totals are a source measure, reported once per source** — property refs carry no connection provenance, so a second connection of the same source would otherwise show the first one's count.
- **Replay emits only when no received event is queued or processing** — re-emitting over a live event would map the same record twice.
- **Replay of a `transformed` record resumes at load from the stored neutral lead** — a lost or terminally failed load event must not repeat the vendor call made in transform.
- **Never log payloads, keys or code** — raw personal data belongs in the Inbound record only.
- **CSV import accepts at most 5,000 data rows** — why: TODO(owner).

## Decisions

### Three phases, one record

- **Problem:** mapping may call a vendor and emit a command; one worker event doing both would repeat the vendor call whenever the command failed.
- **Choice:** extract stores the raw record (or quarantine row) before parsing; transform maps it to a neutral lead stored on the record; load runs `lead.ingest` from that stored lead. States are `received → transformed → loaded` or `blocked` at the failed phase; replay resumes there.
- **Keep aligned:** [inbound commands](../../packages/contracts/src/commands/inbound.ts), [inbound events](../../packages/contracts/src/events/inbound.ts), [accept handler](../../packages/core/src/commands/inbound-accept.ts), [transform handler](../../packages/core/src/commands/inbound-transform.ts), [load handler](../../packages/core/src/commands/inbound-load.ts), [replay handler](../../packages/core/src/commands/inbound-replay.ts), [subscriber](../../apps/worker/src/subscribers.ts).

### Connections identify the tenant

- **Problem:** a single Meta app receives every Account's page leads, and a Google Ads secret identifies one form.
- **Choice:** create one connection per Account and Source; route Meta by `page_id` and verify Google Ads by the form's secret.
- **Keep aligned:** [connection commands](../../packages/contracts/src/commands/connection.ts), [connection handler](../../packages/core/src/commands/connection-create.ts), [Google Ads receiver](../../apps/api/src/inbound/google-ads.ts), [Meta receiver](../../apps/api/src/inbound/meta-lead-ads.ts).

### Transformed event across a failed deploy

- **Problem:** an old worker restored by a failed deploy acknowledges `temari.inbound.transformed.v1` without loading; the record stays `transformed` and `inbound.replay` resumes it at load.
- **Choice:** treat this as a known limit: deploy the load subscriber before any producer emits the event; after a rollback that acknowledged a pending load event, roll forward to the new build and then replay the record with `inbound.replay` — the old build rejects `transformed` records as not replayable, so replaying on it leaves the record unloaded.
- **Keep aligned:** [inbound events](../../packages/contracts/src/events/inbound.ts), [replay handler](../../packages/core/src/commands/inbound-replay.ts), [subscriber](../../apps/worker/src/subscribers.ts), [deploy script](../../scripts/deploy.sh).

### Retryable errors versus blocking errors

- **Problem:** an unreachable vendor, a lane paused by the breaker, and an unmappable payload all hold work, but only some resolve on their own.
- **Choice:** retryable adapter errors retry with backoff in the record's lane; an open lane holds its rows unclaimed until a probe or a manual `lane.resume`; other errors block the record at the failed phase and let `inbound.replay` reset it.
- **Keep aligned:** [RetryableError](../../packages/adapters/src/meta-lead-ads/graph.ts), [subscriber](../../apps/worker/src/subscribers.ts), [replay command](../../packages/core/src/commands/inbound-replay.ts), [outbox](../../packages/core/src/outbox.ts), [lane workers](../../apps/worker/src/lanes.ts).
