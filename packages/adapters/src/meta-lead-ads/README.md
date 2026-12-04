# Meta Lead Ads

Meta sends every page's `leadgen` webhook to `POST /v1/inbound/meta_lead_ads`. The API
verifies `X-Hub-Signature-256` (HMAC-SHA256 of the raw body with `META_APP_SECRET`) and
routes each change by `value.page_id` or `entry.id` to a `meta_lead_ads` connection.
A verify token handshake is served on `GET` the same path.

Only `field === 'leadgen'` changes become `inbound.accept` records, keyed by `leadgen_id`.
Unknown pages are logged as `{event:'meta_unrouted', count}` and skipped; a valid signature
always gets `200 {}`.

`fetchMetaLead` calls Graph with the encrypted page token decrypted by the worker.
`RetryableError` (5xx, 429, network) is re-thrown by the subscriber so the outbox retries;
4xx blocks the inbound record with the Graph error message. No token is logged or returned.

`metaLeadMapper` uses `full_name`, else `first_name` + `last_name`; contacts come from
`email`/`phone_number` and `work_email`/`work_phone_number` (labelled `work`). Unknown
`field_data` names and `form_id`, `ad_id`, `campaign_id`, `is_organic` become attributes.
No phone or email throws, which blocks the record until `inbound.replay`.
