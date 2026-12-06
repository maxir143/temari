import { createHmac } from 'node:crypto';
import { promises as dns, type LookupAddress } from 'node:dns';
import type { LookupFunction } from 'node:net';
import {
  accountFromSource,
  webhookDeliveryRequestedV1,
  type CommandName,
  type EventEnvelope,
} from '@temari/contracts';
import {
  checkWebhookUrl,
  readConnectionCredential,
  executeCommand,
  hasActiveWebhookSubscription,
  isBlockedAddress,
  loadWebhookSubscriptionForDelivery,
  type Db,
  type SecretKey,
} from '@temari/core';
import { Agent, fetch as undiciFetch } from 'undici';
import type { Handler } from '@temari/core';
import type { Subscriber } from './subscribers.ts';

/** Registered for every public event type: fan-out is one command in one transaction. */
export function createWebhookFanout(
  db: Db,
  handlers?: Partial<Record<CommandName, Handler>>,
): Subscriber {
  return async (envelope) => {
    const accountId = accountFromSource(envelope.source);
    if (!accountId) return;
    if (!await hasActiveWebhookSubscription(db, accountId, envelope.type)) return;
    await executeCommand(db, 'webhook.fanout', { event: envelope }, {
      accountId,
      actor: { type: 'system', id: 'worker' },
      correlationId: envelope.id,
      idempotencyKey: `webhook.fanout:${envelope.id}`,
    }, handlers);
  };
}

export type WebhookLookup = (
  hostname: string,
  options: { all: true },
) => Promise<LookupAddress[]>;

/** DNS and POST are bounded separately: 3s + 10s < the outbox's 5-minute lease. */
export const WEBHOOK_DNS_TIMEOUT_MS = 3_000;
export const WEBHOOK_FETCH_TIMEOUT_MS = 10_000;

export type WebhookDeliveryConfig = {
  db: Db;
  secretsKey?: SecretKey;
  allowPrivate?: boolean;
  fetchImpl?: typeof fetch;
  lookup?: WebhookLookup;
  lookupTimeoutMs?: number;
  now?: () => number;
};

function blocked(subscriptionId: string): void {
  console.log(JSON.stringify({ event: 'webhook.blocked', subscription_id: subscriptionId }));
}

function failed(subscriptionId: string, status: number): void {
  console.log(JSON.stringify({ event: 'webhook.failed', subscription_id: subscriptionId, status }));
}

/**
 * The lookup undici's connector uses: every address is checked before any is
 * returned, and the address handed to net.connect comes from that same answer.
 * A second system lookup inside net.connect would let DNS rebinding swap it.
 */
export function createPinnedLookup(config: {
  allowPrivate: boolean;
  lookup?: WebhookLookup;
  timeoutMs?: number;
}): LookupFunction {
  const resolve = config.lookup ?? ((hostname, options) => dns.lookup(hostname, options));
  const timeoutMs = config.timeoutMs ?? WEBHOOK_DNS_TIMEOUT_MS;

  return (hostname, options, callback) => {
    void (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const addresses = await Promise.race([
          resolve(hostname, { all: true }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`webhook DNS lookup timed out after ${timeoutMs}ms`)),
              timeoutMs,
            );
          }),
        ]);
        if (addresses.length === 0) throw new Error('webhook host has no DNS addresses');
        if (!config.allowPrivate && addresses.some((address) => isBlockedAddress(address.address))) {
          throw new Error('webhook host resolves to a blocked address');
        }
        if (options.all === true) {
          callback(null, addresses);
        } else {
          const selected = addresses.find((address) =>
            !options.family || options.family === 0 || address.family === options.family,
          ) ?? addresses[0]!;
          callback(null, selected.address, selected.family);
        }
      } catch (error) {
        const failure = error instanceof Error ? error : new Error('webhook DNS lookup failed');
        callback(failure, '', undefined);
      } finally {
        if (timer) clearTimeout(timer);
      }
    })();
  };
}

export function createWebhookDelivery(config: WebhookDeliveryConfig): Subscriber {
  const {
    db, secretsKey, allowPrivate = false, now = Date.now,
  } = config;
  // The dispatcher is from undici, so undici's fetch is the default. Tests may
  // inject their own fetch; the worker's shared Node fetch must never be used here.
  const networkFetch = (config.fetchImpl ?? undiciFetch) as typeof fetch;
  const lookup = createPinnedLookup({
    allowPrivate,
    lookup: config.lookup,
    timeoutMs: config.lookupTimeoutMs,
  });

  return async (envelope) => {
    const { subscription_id, event } = webhookDeliveryRequestedV1.data.parse(envelope.data);
    const accountId = accountFromSource(envelope.source);
    if (!accountId) return;

    const subscription = await loadWebhookSubscriptionForDelivery(db, accountId, subscription_id);
    if (!subscription || subscription.status !== 'active') return;

    let url: URL;
    try {
      url = checkWebhookUrl(subscription.url, { allowPrivate });
    } catch {
      blocked(subscription_id);
      return;
    }

    if (!secretsKey) throw new Error('webhook subscription is not configured');
    const secret = readConnectionCredential(subscription.secretCiphertext, secretsKey);
    if (!secret.startsWith('whsec_')) throw new Error('invalid webhook secret');
    const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
    const timestamp = Math.floor(now() / 1000);
    // Consumers dedupe on the original event id, not the internal delivery id.
    const body = JSON.stringify(event);
    const signature = createHmac('sha256', key)
      .update(`${event.id}.${timestamp}.${body}`)
      .digest('base64');

    const dispatcher = new Agent({ connect: { lookup } });
    let failureStatus = 0;
    try {
      const init: RequestInit & { dispatcher: Agent } = {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': 'Temari-Webhooks/1',
          'webhook-id': event.id,
          'webhook-timestamp': String(timestamp),
          'webhook-signature': `v1,${signature}`,
        },
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(WEBHOOK_FETCH_TIMEOUT_MS),
        dispatcher,
      };
      const response = await networkFetch(url, init);
      if (response.status < 200 || response.status >= 300) {
        failureStatus = response.status;
        await response.body?.cancel().catch(() => undefined);
        throw Object.assign(
          new Error(`webhook delivery failed with status ${response.status}`),
          { retryable: response.status === 429 || response.status >= 500 },
        );
      }
      // Release the connection without buffering an attacker-controlled body.
      // An unread body keeps a socket and its TLS session open.
      await response.body?.cancel().catch(() => undefined);
    } catch (error) {
      failed(subscription_id, failureStatus);
      // No HTTP status: timeout or network failure, which counts toward the webhook lane.
      if (failureStatus === 0 && error instanceof Error) {
        throw Object.assign(error, { retryable: true });
      }
      throw error;
    } finally {
      await dispatcher.close();
    }
  };
}
