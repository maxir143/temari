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

## Delivery behavior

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
- `temari.auth.otp_requested.v1` is a subscribable event but carries the OTP
  code. Only Account-scoped events from an Account on the `webhook` OTP channel
  are emitted for fan-out; an Account on `log`, or a webhook channel with no
  active subscription, gets the worker log line instead.
