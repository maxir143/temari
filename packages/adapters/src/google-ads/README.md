# Google Ads lead form webhook

`POST /v1/inbound/google_ads/:connection_id` receives the webhook. `parseGoogleAdsWebhook`
requires `lead_id` and `user_column_data` and keeps unknown fields. It returns the key
separately from `payload`; the payload sent to `inbound.accept` never contains `google_key`.

## Auth

`google_key` is the secret returned by `connection.create` for that account's connection.
The route compares it in constant time; a missing, wrong or inactive key and an unknown
connection all answer `403 {"error":"forbidden"}`. Nothing about the payload is logged.

## Dedup

The dedup key is `lead_id`, so provider retries produce one `inbound_records` row. The
worker runs `googleAdsMapper` once the `temari.inbound.received.v1` event is drained.

## Mapping quirks

- Known fields are found by `column_id`; `column_name` is only a label.
- Name: `FULL_NAME`, else `FIRST_NAME` + `LAST_NAME`.
- Contacts: `PHONE_NUMBER`, `EMAIL`, plus `WORK_PHONE`/`WORK_EMAIL` labelled `work`.
- No phone and no email throws `no phone or email`; the record ends `blocked` and can be replayed.
- Other columns are attributes keyed by `column_name` (not `column_id`), plus `form_id`,
  `campaign_id`, `adgroup_id`, `gcl_id` and `is_test` from the envelope.
- `source` is always `google_ads`; `source_ref` is `lead_id`.
