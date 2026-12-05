import { authOtpRequestedV1 } from '@temari/contracts';
import { COMMAND_ACCESS, CommandError, executeCommand, newId, type Db } from '@temari/core';
import { outbox } from '@temari/core/testing';;
import { createTestDb } from '@temari/core/testing';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.ts';

process.env.SECRETS_KEY ??= Buffer.alloc(32, 7).toString('base64');

const json = { 'Content-Type': 'application/json' };
const EMAIL = 'reviewer@temari.local';
const account = { name: 'Review broker', country: 'MX', timezone: 'America/Mexico_City' };
const systemCtx = {
  accountId: null,
  actor: { type: 'system', id: 'test_runner' },
  correlationId: 'review',
} as const;

function stubDb(overrides: Record<string, unknown>): Db {
  return overrides as unknown as Db;
}

function refusingApp(message: string) {
  return createApp({
    db: stubDb({
      transaction: async () => {
        throw new CommandError('send_blocked', message);
      },
    }),
  });
}

async function postRefused(app: ReturnType<typeof createApp>) {
  return app.request('/v1/commands/auth.otp_request', {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ email: EMAIL }),
  });
}

describe('send_blocked error contract', () => {
  it('returns only the four whitelisted policy reasons and never echoes another message', async () => {
    const allowed = ['opted_out', 'opt_out_pending', 'assistant_paused', 'template_required'];
    for (const reason of allowed) {
      const res = await postRefused(refusingApp(reason));
      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({ error: 'send_blocked', reason });
    }

    const arbitrary = [
      'secret-message',
      'template_required: secret detail',
      'template_required ',
      'Template_required',
      'opted_out_and_more',
      `line one\n${'opted_out'}`,
    ];
    for (const message of arbitrary) {
      const res = await postRefused(refusingApp(message));
      const text = await res.text();
      expect(res.status).toBe(422);
      expect(JSON.parse(text)).toEqual({ error: 'send_blocked' });
      expect(text).not.toContain('secret');
      expect(text).not.toContain('line one');
    }
  });

  it('documents a 422 response on every public command route', async () => {
    const app = createApp({ db: stubDb({}) });
    const res = await app.request('/openapi.json');
    expect(res.status).toBe(200);
    const doc = (await res.json()) as {
      paths?: Record<string, Record<string, { responses?: Record<string, unknown> }>>;
    };

    const commandPaths = Object.keys(doc.paths ?? {}).filter((path) =>
      path.startsWith('/v1/commands/'));
    expect(commandPaths.length).toBeGreaterThan(0);
    for (const path of commandPaths) {
      const name = path.slice('/v1/commands/'.length);
      if (COMMAND_ACCESS[name as keyof typeof COMMAND_ACCESS] === 'internal') continue;
      expect(doc.paths![path]!.post?.responses, path).toHaveProperty('422');
    }
    expect(doc.paths?.['/v1/commands/message.send']?.post?.responses).toHaveProperty('422');
  });

  it('still answers 403 to a scoped key that lacks leads:write', async () => {
    const db = await createTestDb();
    const app = createApp({ db });

    await executeCommand(db, 'waitlist.join', { email: EMAIL }, systemCtx);
    expect((await postRefused(app)).status).toBe(200);
    const event = (await db.select().from(outbox))
      .find((row) => row.type === 'temari.auth.otp_requested.v1');
    const code = authOtpRequestedV1.data.parse(event?.envelope.data).code;
    const verified = await app.request('/v1/commands/auth.otp_verify', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ email: EMAIL, code, account }),
    });
    expect(verified.status).toBe(200);
    const owner = (await verified.json()) as { api_key: string };

    const issued = await app.request('/v1/commands/apikey.issue', {
      method: 'POST',
      headers: { ...json, Authorization: `Bearer ${owner.api_key}` },
      body: JSON.stringify({ name: 'read-only', scopes: ['leads:read'] }),
    });
    expect(issued.status).toBe(200);
    const limited = (await issued.json()) as { api_key: string };

    const refused = await app.request('/v1/commands/message.send', {
      method: 'POST',
      headers: { ...json, Authorization: `Bearer ${limited.api_key}` },
      body: JSON.stringify({
        lead_id: newId(),
        channel: 'whatsapp',
        connection_id: newId(),
        body: 'Hola',
      }),
    });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: 'forbidden' });
  });
});

