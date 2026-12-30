# Outbound webhooks

`webhook.create` returns a secret once (`whsec_` + base64 of 32 bytes) and stores
only its encrypted form. Each subscription receives a signed copy of the event
envelope when an event's `type` is in its `event_types`.

## Request

```http
POST <subscription url>
content-type: application/json
user-agent: Temari-Webhooks/1
webhook-id: <original event.id>
webhook-timestamp: <unix seconds>
webhook-signature: v1,<base64 HMAC-SHA256>
```

The body is the original event envelope, unchanged: `specversion`, `id`,
`type`, `source`, `subject`, `time`, `data`, `temariactor` and
`temaricorrelation`. The `webhook-id` is that event's `id`, not the internal
`delivery_requested` event id. There is no wrapper around the envelope.

## Signing

The signed string is `${webhook-id}.${webhook-timestamp}.${rawRequestBody}`.
The HMAC key is the base64-decoded secret after the `whsec_` prefix. Verify the
raw bytes you received; re-serializing JSON changes the signature.

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

function verify(rawBody, headers, secret, nowSeconds = Date.now() / 1000) {
  const id = headers['webhook-id'];
  const timestamp = Number(headers['webhook-timestamp']);
  const header = headers['webhook-signature'] ?? '';
  if (!id || !Number.isInteger(timestamp) || Math.abs(nowSeconds - timestamp) > 300) {
    return false; // five-minute tolerance
  }
  const [version, encoded] = header.split(',');
  if (version !== 'v1' || !encoded) return false;

  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.${rawBody}`).digest();
  const received = Buffer.from(encoded, 'base64');
  return received.length === expected.length && timingSafeEqual(received, expected);
}
```

Use a constant-time compare, reject stale timestamps and keep the secret out of
logs. Rotate by creating a new subscription and deleting the old one.

## Signed file requests

When the worker reads a lead's voice note or photo, it sends a `GET` to the exact
link the host sent in `attachments`, with `user-agent: Temari-Media/1` and three
headers:

```http
GET <media url, exactly as sent>
user-agent: Temari-Media/1
webhook-id: <fresh random UUID for this request>
webhook-timestamp: <unix seconds>
webhook-signature: v1,<base64 HMAC-SHA256> v1,<next signature>
```

`webhook-id` is a fresh random UUID per request; a host may keep it and refuse a replay. The signed string is `${webhook-id}.${webhook-timestamp}.${url}`, where `url` is the
link exactly as the host sent it. There is one `v1,` signature per active
subscription of the account, separated by one space: accept the request if any one
matches. The HMAC key is the same as for deliveries (the base64-decoded secret after
`whsec_`). Temari signs only the first request; a redirect hop has no signature
headers. Reject a timestamp more than five minutes from your clock.

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

function verifyFileRequest(url, headers, secrets, nowSeconds = Date.now() / 1000) {
  const id = headers['webhook-id'];
  const timestamp = Number(headers['webhook-timestamp']);
  if (!id || !Number.isInteger(timestamp) || Math.abs(nowSeconds - timestamp) > 300) {
    return false; // five-minute tolerance
  }
  const expected = secrets.map((secret) =>
    createHmac('sha256', Buffer.from(secret.replace(/^whsec_/, ''), 'base64'))
      .update(`${id}.${timestamp}.${url}`)
      .digest(),
  );
  return (headers['webhook-signature'] ?? '').split(' ').some((item) => {
    const [version, encoded] = item.split(',');
    if (version !== 'v1' || !encoded) return false;
    const received = Buffer.from(encoded, 'base64');
    return expected.some((key) => received.length === key.length && timingSafeEqual(received, key));
  });
}
```

## Delivery behavior

- Appointment events (`booked`, `updated`, `cancelled`, `completed`) carry nullable
  `property_id`; `booked`, `updated` and `cancelled` also allow `lead_id` null for
  busy time, while `completed` keeps a non-null `lead_id` because busy time has no
  outcome. `updated` carries `starts_at`, `ends_at` and `previous_starts_at` (equal
  to `starts_at` when the time did not move).

- Message events carry `attachments`: up to 10 media links, each
  `{ type: image|video|audio|web_page|file, url (https), text?, metadata? }`; Temari
  stores and forwards outgoing links only and never fetches them, and `metadata` is host-owned.
  The exception is an inbound lead voice note or photo: the worker opens it when its model
  slot is bound ([host API](../../../docs/host-api.md#voice-notes-and-photos)).
  `withheld` carries the same `body` and `attachments` (empty when none) the host may
  deliver itself.
- Lead handed-off events (`temari.lead.handed_off.v1`) carry nullable `note`
  (trimmed 1–1000) and boolean `repeat`; `repeat: true` means an assistant repeat
  or listening alert on a lead already in handoff, with no handoff message sent.
  Any other repeat emits nothing.
- Message events carry a nullable `category` (`first_contact | reply | follow_up |
  visit_reminder | rebook | handoff | email`, null for a human send, inbound or logged
  message). `delivery_requested`, `withheld`, `sent` and `failed` carry `channel` and
  nullable `service`; `delivery_requested` and `withheld` also carry `activity_id` (set
  for a visit reminder or rebook) and `withheld` carries the channel and service it
  would have used. A host picks its template from `category` and may drop reminder
  categories it does not send.
- The worker signs and posts each delivery independently. A failing endpoint
  does not delay the other subscriptions; the outbox retries with capped
  exponential backoff (about 9 hours, up to about 11 hours with jitter) on
  non-2xx, timeout and network errors.
- Delivery is **at least once**: a retry can reuse the same `webhook-id`.
  Dedupe on `webhook-id` and make handlers idempotent.
- **Ordering is not guaranteed.** Events can arrive late or out of order; use
  `time` and the event data rather than arrival order.
- Redirects are not followed (only 2xx is accepted). The URL is checked at save
  time and again at delivery: if any DNS answer is in a private, loopback,
  link-local, CGNAT, documentation, reserved or multicast range, no address from
  that answer is used. The connected address comes from the checked answer.
  `WEBHOOK_ALLOW_PRIVATE=1` allows http and private addresses for local e2e
  only.
- DNS resolution is capped at 3s and the POST at 10s (at most 15s per
  delivery) so a hostile endpoint cannot hold the shared outbox batch past its
  five-minute lease. A timed-out delivery is retried like a failed one.
- Internal events (outbox commands, webhook delivery requests) are never
  subscribable. The subscribable types are the non-internal types in the event
  catalog (`packages/contracts/src/catalog.ts`, also served as command/event
  schemas by `/openapi.json`). Read them from the catalog; do not hand-copy a
  list that can drift.

## Other event fields

- `reason` (1–500 characters) is the reason given for the change. It is on
  `temari.lead.handed_off.v1`, `temari.lead.handoff_unanswered.v1` and
  `temari.lead.opted_in.v1`, and optional on `temari.lead.stage_changed.v1`.
- `tags` (on `temari.lead.handed_off.v1`) lists the conversation's tags at
  handoff: any of `complaint`, `legal`, `broker`, `seller`.
- `open_questions` (on `temari.lead.handed_off.v1`) lists the questions that handoff
  delivered, oldest first: `question_id`, `message_id`, `property_id` (nullable),
  `missing` and `asked_at`. Empty when none.
- `reply_until` (on `temari.message.withheld.v1`) is the end of the lead's reply
  window. The window had closed when the reply was due, so the reply was held
  back. `reason` is always `window_closed`.
