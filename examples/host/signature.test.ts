import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { verifyWebhookSignature } from './server.ts';

const secret = `whsec_${Buffer.alloc(32, 7).toString('base64')}`;
const now = 1_800_000_000;
const eventId = 'evt_example_1';
const rawBody = JSON.stringify({ id: eventId, type: 'temari.message.delivery_requested.v1' });

function sign(id: string, timestamp: number, body: string, signingSecret = secret): string {
  const key = Buffer.from(signingSecret.replace(/^whsec_/, ''), 'base64');
  const digest = createHmac('sha256', key)
    .update(`${id}.${timestamp}.${body}`)
    .digest('base64');
  return `v1,${digest}`;
}

function headers(signature: string, timestamp = now, id = eventId) {
  return {
    'webhook-id': id,
    'webhook-timestamp': String(timestamp),
    'webhook-signature': signature,
  };
}

test('accepts a valid signature', () => {
  assert.equal(
    verifyWebhookSignature(rawBody, headers(sign(eventId, now, rawBody)), secret, now),
    true,
  );
});

test('rejects a signature made with a wrong secret', () => {
  const otherSecret = `whsec_${Buffer.alloc(32, 9).toString('base64')}`;
  assert.equal(
    verifyWebhookSignature(rawBody, headers(sign(eventId, now, rawBody, otherSecret)), secret, now),
    false,
  );
});

test('rejects a changed body', () => {
  const signature = sign(eventId, now, rawBody);
  assert.equal(
    verifyWebhookSignature(`${rawBody} `, headers(signature), secret, now),
    false,
  );
});

test('rejects an old timestamp', () => {
  const old = now - 301;
  assert.equal(
    verifyWebhookSignature(rawBody, headers(sign(eventId, old, rawBody), old), secret, now),
    false,
  );
});
