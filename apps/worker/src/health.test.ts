import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { startHealthServer } from './health.ts';

describe('worker health server', () => {
  let server: Server | undefined;

  afterEach(async () => {
    const current = server;
    if (!current) return;
    await new Promise<void>((resolve) => current.close(() => resolve()));
    server = undefined;
  });

  async function healthUrl(check: () => Promise<boolean>): Promise<string> {
    server = startHealthServer(0, check);
    if (!server.listening) await once(server, 'listening');
    const address = server.address() as AddressInfo;
    return `http://127.0.0.1:${address.port}/health`;
  }

  it('answers 200 and no-store when the check passes', async () => {
    const res = await fetch(await healthUrl(async () => true));

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ ok: true });
  });

  it('answers 503 and no-store when the check fails', async () => {
    const res = await fetch(await healthUrl(async () => false));

    expect(res.status).toBe(503);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ ok: false });
  });

  it('answers 503 without details when the check throws', async () => {
    const res = await fetch(await healthUrl(async () => {
      throw new Error('secret-db-detail');
    }));
    const text = await res.text();

    expect(res.status).toBe(503);
    expect(JSON.parse(text)).toEqual({ ok: false });
    expect(text).not.toContain('secret-db-detail');
  });
});
