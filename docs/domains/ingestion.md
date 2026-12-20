# Ingestion

Terms are defined in [glossary](../glossary.md).

## Purpose

Move every inbound payload through the three [ETL phases](../glossary.md) — extract, transform, load — before trying to understand it, so a bad Mapping or a vendor outage cannot lose a [Lead](../glossary.md), and a load failure never repeats a vendor call.

## Rules

- **Extract stores the raw Inbound record verbatim before parsing for meaning** — a mapper or parser bug is fixable only if the original payload survives.
- **Only an authenticated body is quarantined** — storing unauthenticated bodies lets anyone who knows a connection id fill storage.
- **A body that fails to parse after its secret verifies is kept in the platform [quarantine](../glossary.md) and the provider gets a non-2xx answer** — the provider retries, and a parser bug stays visible instead of losing the lead.
- **The quarantine holds no `account_id`: the account is unknown until the body parses; it is encrypted and readable only by the platform operator** — the one documented exception to tenant rows.
- **Answer a webhook before doing vendor work** — a caller times out and retries; the response must not wait on a slow upstream call. No vendor webhook route ships today; the rule returns with the next receiver.
- **Deduplicate by provider ID or payload hash, unique per connection** — providers retry, and a repeated webhook must not create another record or Event.
- **A payload hash uses canonical JSON, not raw `JSON.stringify`** — reordered object keys must not turn one provider retry into a second Inbound record.
- **Connections belong to one Account and carry only the `csv` or `api` source** — a Connection is still the tenant boundary for an inbound record, even though no vendor receiver ships.
- **Verify the connection secret or signature before accepting a payload** — an open receiver is a free write path into another Account.
- **Transform runs in the worker from an Outbox Event, not in the request** — the mapping may need a vendor call and must not hold the webhook open.
- **A neutral transform carries either a lead or a property; load dispatches by shape** — inventory and people share one raw-first record without teaching core vendor field names.
- **Mappers live in adapters and turn the raw payload into a neutral shape stored on the record** — core sees neutral shapes and does not learn vendor field names.
- **A retryable vendor failure retries in the record's [lane](../glossary.md) with backoff** — a network blip must not become lost work, and one vendor must not burn unrelated events' attempts.
- **A paused lane loses nothing: rows wait unclaimed and resume in order** — no lead is lost while a vendor is down.
- **Load calls `lead.ingest` from the stored neutral lead and retries separately** — a load failure must never repeat the vendor call made in transform.
- **Record states are `received → transformed → loaded`, or `blocked` with the phase that failed and a reason; replay resumes at that phase** — a human can repair the mapping or load without asking the provider to resend.
- **`import.records` lists Inbound records per Account, with no `payload`** — a lead stuck in blocked records is never contacted, so the rows must be visible to repair; the raw vendor payload never leaves core.
- **Replay emits only when no received event is queued or processing** — re-emitting over a live event would map the same record twice.
- **Replay of a `transformed` record resumes at load from the stored neutral lead** — a lost or terminally failed load event must not repeat the vendor call made in transform.
- **Never log payloads, keys or code** — raw personal data belongs in the Inbound record only.
- **CSV import accepts at most 5,000 data rows** — why: TODO(owner).
- **Any CSV header row is accepted: a repeated name is renamed (`name_2`)** — refusing the file loses the whole import over one column name.
- **A CSV row that fails a transform is skipped and counted, never fatal** — one bad cell must not stop the other rows, and `csv_file.test` shows the same errors before the load.
- **One CSV mapping targets one kind, lead or property; only known target paths are accepted** — a typo must not silently drop a column, and the panel builds its target list from the same whitelist.
- **A mapping writes dotted canonical target paths; the jsonb roots are never a target** — only the fields in `CSV_TARGET_FIELDS` are mappable, so a wide CSV does not clutter the mapping.
- **A field reads its value from `columns` by `mode`: `single` one column, `chain` the first non-empty column in order, `concat` the non-empty ones joined by `separator`, `constant` one `value` with no columns applied to every row; the transforms then run on that resolved value** — a file with three phone columns maps without a JS snippet, `default` stays the fallback for an all-empty source, and `constant` covers a target whose column is missing from the CSV.
- **Every column of a chain or concat source counts as mapped** — a column listed as a fallback must not also land in the preserved jsonb dump.
- **`trace: true` makes `csv.transform_preview` return, per field, the source columns and each op's `before → after`** — the panel shows the live sample strip, and a load pays nothing for it.
- **An unmapped column is not saved; the raw row in `inbound_records.payload.row` is the backfill structure** — a wide file must not dump vendor garbage into a lead, and a later mapping recovers the cell from the stored row.
- **The CSV delimiter is auto-detected (`;`, tab) from the header line and can be overridden at upload** — spreadsheets exported on this market arrive semicolon-separated and must parse without a manual step.
- **Every transform op declares its input and output kind in `TRANSFORM_OP_META`; a chain op that cannot read the previous output is refused server-side and filtered in the panel** — a dead chain must fail at config time, not at load.
- **Upload suggests a mapping from canonical header synonyms; a proven columns-hash template takes precedence** — auto-mapping is a service concern: the panel shows the suggestion, it never re-derives it.
- **No file loads before `csv_file.test` passes with zero row errors over up to 100 seeded random rows (all rows if the file is smaller)** — the user approves real data, not a promise; the same gate covers the proven-template auto-load at upload.
- **The tested mapping is stored on the file row; `csv_file.start` takes only the file id** — the mapping the user tested is exactly the one that loads, and the gate cannot be bypassed with a different one.
- **`csv_file.test` is refused while the file is `loading`** — every batch of a multi-run load must read the same mapping revision, so a remap waits for the file to settle.
- **Legacy `csv.preview`, `csv.import` and `lead.import_csv` commands are removed; `csv_file.*` is the only import path; the adapter keeps the legacy payload branch only for already-stored rows** — one pipeline, one error surface.
- **CSV targets use entity refs: lead `source_ref` → `ref_id`; property `external.external_id` → `ref_id` with `ref_source` `csv`** — a feed's own id lands in the same field as an API ref.
- **A CSV file is stored raw at upload: every row becomes an inbound record with `csv_file_id` and `load_state = pending`, before any mapping exists** — an upload must survive a mapper fix, and the extract phase never waits on the user.
- **The template key is `sha256` over the trimmed, sorted header names; one template per (account, category, columns hash)** — the same columns in another order reuse the approved mapping, a renamed column does not.
- **An upload whose column hash already has a template starts loading at once; otherwise it waits in `pending_mapping` until `csv_file.start` approves a mapping** — the first file needs a preview, later files of the same shape must not.
- **`csv.transform_preview` is a seeded deterministic window over the file, never a write; the load itself only runs in the worker** — the user approves exactly what the load will do, and no row is mapped twice by a preview.
- **A CSV row that fails mapping, the mapper or the target is marked `failed` with its errors and skipped** — one bad row must not abort the file or repeat the other rows.
- **The file settles only when no row is pending: `loaded`, `partial` or `failed`; a template becomes `proven` once a run loaded a row** — progress must be readable without counting rows, and only a template that actually worked auto-loads.
- **A load and a retry run the mapping stored on the file, never the account's current template** — a template edited after approval must not reach a load that was proven for another revision. A proven template naming a target this build dropped goes back to `pending_mapping` instead of auto-loading, and is offered as an editable suggestion. `csv_file.retag` is the exception: it selects and tests the destination category's current template for the hash and replaces the file's mapping, because a mapping written for the old category cannot load the new one.
- **The worker loads at most 500 pending rows per run and re-emits the file event while rows remain** — a large file drains over several runs instead of one long transaction.
- **`CSV_REQUIRED_GROUPS` gates the test: a mapping that hits none of a group's paths gives every row `Mapeo incompleto — …`** — a file with no phone and no email cannot load a lead, so start stays blocked until a required target is mapped.
- **A file carries one duplicate strategy, `append` by default; `fill_blanks` fills only empty lead fields, `overwrite` replaces them** — one import's intent is chosen once, and today's append-inquiry behavior stays the default. Properties upsert by `ref_id` and ignore it.
- **`csv_file.set_strategy` is refused once the file left `pending_mapping`** — a strategy changed after start would apply to half a file.
- **The test reports contact collisions in-file and against existing leads, capped at 50 rows each, and still passes** — a duplicate is a decision for the strategy, not a reason to block the file.
- **`csv_file.retag` and `csv_file.retry` requeue rows without touching loaded ones** — the category was wrong, not the data already loaded.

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
- **Keep aligned:** [inbound events](../../packages/contracts/src/events/inbound.ts), [replay handler](../../packages/core/src/commands/inbound-replay.ts), [subscriber](../../apps/worker/src/subscribers.ts).

### Retryable errors versus blocking errors

- **Problem:** an unreachable vendor, a lane paused by the breaker, and an unmappable payload all hold work, but only some resolve on their own.
- **Choice:** retryable adapter errors retry with backoff in the record's lane; an open lane holds its rows unclaimed until a probe or a manual `lane.resume`; other errors block the record at the failed phase and let `inbound.replay` reset it.
- **Keep aligned:** [RetryableError](../../packages/adapters/src/errors.ts), [subscriber](../../apps/worker/src/subscribers.ts), [replay command](../../packages/core/src/commands/inbound-replay.ts), [outbox](../../packages/core/src/outbox.ts), [lane workers](../../apps/worker/src/lanes.ts).
