# Ingestion

Terms are defined in [glossary](../glossary.md).

## Purpose

Get every inbound payload into the system before trying to understand it, so a bad Mapping cannot lose a [Lead](../glossary.md).

## Rules

- **Store the raw Inbound record verbatim before mapping** — a mapper bug is fixable only if the original payload survives.
- **Answer a webhook before doing vendor work** — providers time out and retry; the response must not wait on a slow upstream call.
- **Deduplicate by provider ID or payload hash, unique per connection** — providers retry, and a repeated webhook must not create another record or Event.
- **A payload hash uses canonical JSON, not raw `JSON.stringify`** — reordered object keys must not turn one provider retry into a second Inbound record.
- **Connections belong to one Account; Meta is connected per page and Google Ads per form** — one vendor app serves many Accounts, so tenant identity comes from the connection, not the app.
- **Verify the connection secret or signature before accepting a payload** — an open receiver is a free write path into another Account.
- **Mapping runs in the worker from an Outbox Event, not in the request** — the mapping may need a vendor call and must not hold the webhook open.
- **Mappers live in adapters and produce a `lead.ingest` Command** — core sees neutral shapes and does not learn vendor field names.
- **A mapping failure blocks the record with a reason; replay retries it after a fix** — a human can repair the mapping without asking the provider to resend.
- **Replay emits only when no received event is queued or processing** — re-emitting over a live event would map the same record twice.
- **A transient provider failure is retryable and stays queued with backoff** — blocking on a timeout would turn a network blip into lost work.
- **Never log payloads, keys or code** — raw personal data belongs in the Inbound record only.
- **CSV import accepts at most 5,000 data rows** — why: TODO(owner).

## Decisions

### Raw first, map second

- **Problem:** webhook payloads arrive fast, can be malformed and sometimes need a vendor fetch to complete.
- **Choice:** accept stores the record and emits an internal received Event; the worker maps it with `inbound.map`.
- **Keep aligned:** [inbound commands](../../packages/contracts/src/commands/inbound.ts), [inbound events](../../packages/contracts/src/events/inbound.ts), [accept handler](../../packages/core/src/commands/inbound-accept.ts), [map handler](../../packages/core/src/commands/inbound-map.ts), [subscriber](../../apps/worker/src/subscribers.ts).

### Connections identify the tenant

- **Problem:** a single Meta app receives every Account's page leads, and a Google Ads secret identifies one form.
- **Choice:** create one connection per Account and Source; route Meta by `page_id` and verify Google Ads by the form's secret.
- **Keep aligned:** [connection commands](../../packages/contracts/src/commands/connection.ts), [connection handler](../../packages/core/src/commands/connection-create.ts), [Google Ads receiver](../../apps/api/src/inbound/google-ads.ts), [Meta receiver](../../apps/api/src/inbound/meta-lead-ads.ts).

### Retryable errors versus blocking errors

- **Problem:** an unreachable vendor and an unmappable payload both throw, but only one can resolve on its own.
- **Choice:** rethrow retryable adapter errors so the Outbox retries; record other errors as blocked and let `inbound.replay` reset the record.
- **Keep aligned:** [RetryableError](../../packages/adapters/src/meta-lead-ads/graph.ts), [subscriber](../../apps/worker/src/subscribers.ts), [replay command](../../packages/core/src/commands/inbound-replay.ts), [Outbox retries](../../packages/core/src/outbox.ts).
