import { beforeEach, describe, expect, it } from 'vitest';
import { loadAssistantApiKey } from '../assistant/keys.ts';
import { accountA, accountB, freshDb } from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import type { CommandContext } from '../pipeline.ts';
import { executeCommand, executeQuery } from '../index.ts';
import { assistantKeyGetHandler } from '../queries/assistant-key.ts';
import { decryptSecret } from '../secrets.ts';
import { assistantKeyRemoveHandler } from './assistant-key-remove.ts';
import { createAssistantKeyRotateHandler } from './assistant-key-rotate.ts';
import { createAssistantKeySetHandler } from './assistant-key-set.ts';

const secretsKey = `${'a'.repeat(43)}=`;
const handlers = {
  'assistant_key.set': createAssistantKeySetHandler(secretsKey),
  'assistant_key.rotate': createAssistantKeyRotateHandler(secretsKey),
  'assistant_key.remove': assistantKeyRemoveHandler,
};
const queries = { 'assistant_key.get': assistantKeyGetHandler };
const firstKey = 'sk-byok-test-abcdefghijkl';
const secondKey = 'sk-rotated-test-abcdefghij';

function context(accountId: string): CommandContext {
  return {
    accountId,
    actor: { type: 'user', id: 'user_test' },
    correlationId: 'cmd_test',
    scopes: ['connections:write'],
  };
}

describe('assistant BYOK keys', () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
  });

  it('stores one encrypted key per account and exposes only metadata', async () => {
    expect(await executeCommand(db, 'assistant_key.set', { api_key: firstKey },
      context(accountA), handlers)).toEqual({ last4: 'ijkl', version: 1 });

    const row = await db.query.assistantKeys.findFirst();
    expect(row?.keyCiphertext).not.toContain(firstKey);
    expect(decryptSecret(row!.keyCiphertext, secretsKey)).toBe(firstKey);
    expect(await loadAssistantApiKey(db, accountA, secretsKey)).toBe(firstKey);

    expect(await executeQuery(db, 'assistant_key.get', {}, context(accountA), queries)).toEqual({
      configured: true,
      last4: 'ijkl',
      version: 1,
      rotated_at: expect.any(String),
    });
    expect(await executeQuery(db, 'assistant_key.get', {}, context(accountB), queries)).toEqual({
      configured: false,
      last4: null,
      version: null,
      rotated_at: null,
    });
    expect(await loadAssistantApiKey(db, accountB, secretsKey)).toBeNull();
  });

  it('rotates the ciphertext and refuses a second set', async () => {
    await executeCommand(db, 'assistant_key.set', { api_key: firstKey },
      context(accountA), handlers);
    expect(await executeCommand(db, 'assistant_key.rotate', { api_key: secondKey },
      context(accountA), handlers)).toEqual({ last4: 'ghij', version: 2 });

    const rows = await db.query.assistantKeys.findMany();
    expect(rows).toHaveLength(1);
    expect(decryptSecret(rows[0]!.keyCiphertext, secretsKey)).toBe(secondKey);
    expect(await loadAssistantApiKey(db, accountA, secretsKey)).toBe(secondKey);

    await expect(executeCommand(db, 'assistant_key.set', { api_key: firstKey },
      context(accountA), handlers)).rejects.toMatchObject({ code: 'invalid_input', message: 'already_configured' });
  });

  it('removes the key and leaves no fallback or replayable ciphertext', async () => {
    await executeCommand(db, 'assistant_key.set', { api_key: firstKey },
      context(accountA), handlers);
    expect(await executeCommand(db, 'assistant_key.remove', {}, context(accountA), handlers))
      .toEqual({ removed: true });

    expect(await db.query.assistantKeys.findMany()).toEqual([]);
    expect(await loadAssistantApiKey(db, accountA, secretsKey)).toBeNull();
    await expect(executeCommand(db, 'assistant_key.rotate', { api_key: secondKey },
      context(accountA), handlers)).rejects.toMatchObject({ code: 'invalid_input', message: 'not_configured' });
  });
});
