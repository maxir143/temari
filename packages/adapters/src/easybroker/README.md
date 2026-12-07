# EasyBroker read adapter

`EasyBrokerClient` is a read-only client for one organization's key. Production base
`https://api.easybroker.com/v1`; staging `https://api.stagingeb.com/v1`. Any other
base origin is rejected. The key goes only in `X-Authorization`; no request, response
or error message ever contains it or a vendor payload.

`list(resource, params)` accepts `properties`, `listing_statuses`, `contacts` and
`contact_requests`. Page sizes above 50 are rejected. `page(resource, params, nextUrl?)`
returns one page plus a validated continuation URL, so a caller can persist progress;
`list` is the bounded convenience loop (200 pages). `next_page` is followed only when
it keeps the configured origin, resource path and filters. Requests use `redirect: 'error'`
so the key never follows a redirect. Calls are spaced to at most 15/s by default (documented
quota is 20/s; no separate limiter above 15 is accepted). Fetch failures, 429 and
5xx raise `EasyBrokerRetryableError` with bounded retries and `Retry-After`; 401/403
raise the terminal `EasyBrokerAuthError`. Other statuses and malformed bodies raise
`EasyBrokerError`.

`easybrokerMapper` consumes raw stored envelopes:

- `{ kind: 'property', property, listing_status }` → neutral `property.upsert` input.
  `public_id` is the external id, `updated_at` (status first) is `observed_at`;
  `property_type` picks the core kind (`Departamento`/`Casa`/`Terreno`/`Edificio`,
  otherwise `unit`) and is also kept as the raw `subtype`; `location.name` becomes
  `location_labels.location`. Operations are deduplicated by type;
  `temporary_rental` becomes `rental` with `terms: "temporary_rental: <period>"`.
  Numeric specs carry `m2` for sizes and `years` for age. Statuses map
  `published → available`, `reserved → reserved`, `sold|rented → closed`, all other
  documented statuses → `draft`. Description, images and features stay in the raw
  record only.
- `{ kind: 'contact', contact }` → neutral `lead.ingest` input with
  `source_ref: easybroker:contact:<id>`. Detail `phones`/`emails` arrays are used
  first, then the list-row `phone`/`email`. EB status, probability, tags, agent,
  source and `last_activity_at` live in `attributes` — EB status is never a lead stage.
- `{ kind: 'contact_request', request, contact }` → lead with
  `source_ref: easybroker:contact_request:<id>`, request attributes
  `{property_public_id, message, happened_at, source}` plus contact attributes.
  A request with a null `contact_id` is agent-authored: the mapper throws
  `Error('agent-authored contact request')` so the worker blocks that raw record.

Contact detail fields beyond those above (addresses, notes, custom fields) remain
verbatim in the stored inbound row and are not forwarded. Full vendor field lists
are in the EasyBroker reference docs, not in unit tests.
