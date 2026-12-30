import { beforeEach, describe, expect, it } from 'vitest';
import { loadAccountSecret, loadModelSlot } from '../assistant/secrets.ts';
import { accountA, accountB, freshDb } from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import type { CommandContext } from '../pipeline.ts';
import { executeCommand, executeQuery } from '../index.ts';
import { modelSlotListHandler } from '../queries/model-slot.ts';
import { secretGetHandler, secretListHandler } from '../queries/secret.ts';
import { decryptSecret } from '../secrets.ts';
import { modelSlotClearHandler } from './model-slot-clear.ts';
import { modelSlotSetHandler } from './model-slot-set.ts';
import { secretRemoveHandler } from './secret-remove.ts';
import { createSecretRotateHandler } from './secret-rotate.ts';
import { createSecretSetHandler } from './secret-set.ts';

const secretsKey = `${'a'.repeat(43)}=`;
const handlers = {
  'secret.set': createSecretSetHandler({ secretsKey }),
  'secret.rotate': createSecretRotateHandler({ secretsKey }),
  'secret.remove': secretRemoveHandler,
  'model_slot.set': modelSlotSetHandler,
  'model_slot.clear': modelSlotClearHandler,
};
const queries = {
  'secret.get': secretGetHandler,
  'secret.list': secretListHandler,
  'model_slot.list': modelSlotListHandler,
};
const firstKey = 'sk-byok-test-abcdefghijkl';
const secondKey = 'sk-rotated-test-abcdefghij';
const modelId = 'gpt-6-luna';

function context(accountId: string): CommandContext {
  return {
    accountId,
    actor: { type: 'api_key', id: 'user_test' },
    correlationId: 'cmd_test',
    scopes: ['connections:write'],
  };
}

describe('account secrets and model slots', () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
  });

  it('stores an encrypted secret and exposes only metadata', async () => {
    const stored = await executeCommand(db, 'secret.set', {
      provider: 'openai', label: 'assistant', value: firstKey, metadata: { base_url: 'https://api.openai.com/v1' },
    }, context(accountA), handlers) as { secret_id: string; last4: string; version: number };
    expect(stored).toMatchObject({ last4: 'ijkl', version: 1, provider: 'openai', label: 'assistant' });

    const row = await db.query.accountSecrets.findFirst();
    expect(row?.keyCiphertext).not.toContain(firstKey);
    expect(decryptSecret(row!.keyCiphertext, secretsKey)).toBe(firstKey);
    expect(await loadAccountSecret(db, accountA, stored.secret_id, secretsKey)).toBe(firstKey);

    const meta = await executeQuery(db, 'secret.get', { secret_id: stored.secret_id },
      context(accountA), queries) as Record<string, unknown>;
    expect(meta).toMatchObject({
      secret_id: stored.secret_id,
      last4: 'ijkl',
      version: 1,
      metadata: { base_url: 'https://api.openai.com/v1' },
      in_use: false,
    });
    expect(JSON.stringify(meta)).not.toContain(firstKey);
    expect(JSON.stringify(meta)).not.toContain(row!.keyCiphertext);

    const list = await executeQuery(db, 'secret.list', {}, context(accountB), queries) as { items: unknown[] };
    expect(list.items).toEqual([]);
  });

  it('rotates one secret and keeps a second labelled secret separate', async () => {
    const stored = await executeCommand(db, 'secret.set', {
      provider: 'openai', label: 'assistant', value: firstKey,
    }, context(accountA), handlers) as { secret_id: string };
    await executeCommand(db, 'secret.set', {
      provider: 'openai', label: 'other', value: 'sk-other-test-00001111',
    }, context(accountA), handlers);

    const rotated = await executeCommand(db, 'secret.rotate', {
      secret_id: stored.secret_id, value: secondKey,
    }, context(accountA), handlers);
    expect(rotated).toMatchObject({ last4: 'ghij', version: 2 });

    const rows = await db.query.accountSecrets.findMany();
    expect(rows).toHaveLength(2);
    const rotatedRow = rows.find((row) => row.id === stored.secret_id)!;
    expect(decryptSecret(rotatedRow.keyCiphertext, secretsKey)).toBe(secondKey);
    expect(await loadAccountSecret(db, accountA, stored.secret_id, secretsKey)).toBe(secondKey);

    await expect(executeCommand(db, 'secret.set', {
      provider: 'openai', label: 'assistant', value: firstKey,
    }, context(accountA), handlers)).rejects.toMatchObject({ message: 'already_configured' });
  });

  it('binds slots to a secret and refuses to remove a secret in use', async () => {
    const stored = await executeCommand(db, 'secret.set', {
      provider: 'openai', label: 'assistant', value: firstKey,
    }, context(accountA), handlers) as { secret_id: string };

    await executeCommand(db, 'model_slot.set', {
      slot: 'chat', secret_id: stored.secret_id, model_id: modelId,
    }, context(accountA), handlers);
    await executeCommand(db, 'model_slot.set', {
      slot: 'images', secret_id: stored.secret_id, model_id: 'gpt-image-1',
    }, context(accountA), handlers);

    const slots = await executeQuery(db, 'model_slot.list', {}, context(accountA), queries) as {
      items: Array<Record<string, unknown>>;
    };
    expect(slots.items).toHaveLength(3);
    expect(slots.items.find((item) => item.slot === 'chat')).toMatchObject({
      secret_id: stored.secret_id, provider: 'openai', model_id: modelId, last4: 'ijkl',
    });
    expect(slots.items.find((item) => item.slot === 'transcripts')).toMatchObject({
      secret_id: null, model_id: null,
    });
    expect(await loadModelSlot(db, accountA, 'chat', secretsKey)).toEqual({
      slot: 'chat',
      secretId: stored.secret_id,
      provider: 'openai',
      modelId,
      apiKey: firstKey,
    });
    expect(await loadModelSlot(db, accountA, 'transcripts', secretsKey)).toBeNull();

    const meta = await executeQuery(db, 'secret.get', { secret_id: stored.secret_id },
      context(accountA), queries) as { in_use: boolean };
    expect(meta.in_use).toBe(true);
    await expect(executeCommand(db, 'secret.remove', { secret_id: stored.secret_id },
      context(accountA), handlers)).rejects.toMatchObject({ message: 'secret_in_use' });

    await executeCommand(db, 'model_slot.clear', { slot: 'chat' }, context(accountA), handlers);
    await executeCommand(db, 'model_slot.clear', { slot: 'images' }, context(accountA), handlers);
    expect(await executeCommand(db, 'secret.remove', { secret_id: stored.secret_id },
      context(accountA), handlers)).toEqual({ removed: true });
    expect(await db.query.modelSlots.findMany()).toEqual([]);
    expect(await loadAccountSecret(db, accountA, stored.secret_id, secretsKey)).toBeNull();
  });

  it('refuses an anthropic secret on the transcripts slot and accepts openai', async () => {
    const anthropic = await executeCommand(db, 'secret.set', {
      provider: 'anthropic', label: 'assistant', value: 'sk-ant-test-abcdefghijkl',
    }, context(accountA), handlers) as { secret_id: string };
    await expect(executeCommand(db, 'model_slot.set', {
      slot: 'transcripts', secret_id: anthropic.secret_id, model_id: 'whisper-1',
    }, context(accountA), handlers)).rejects.toMatchObject({
      code: 'invalid_input', message: 'provider_has_no_transcription',
    });

    const openai = await executeCommand(db, 'secret.set', {
      provider: 'openai', label: 'transcripts', value: firstKey,
    }, context(accountA), handlers) as { secret_id: string };
    await expect(executeCommand(db, 'model_slot.set', {
      slot: 'transcripts', secret_id: openai.secret_id, model_id: 'whisper-1',
    }, context(accountA), handlers)).resolves.toMatchObject({ slot: 'transcripts', provider: 'openai' });
  });

  it('cannot bind a slot to another account secret', async () => {
    const stored = await executeCommand(db, 'secret.set', {
      provider: 'openai', label: 'assistant', value: firstKey,
    }, context(accountB), handlers) as { secret_id: string };
    await expect(executeCommand(db, 'model_slot.set', {
      slot: 'chat', secret_id: stored.secret_id, model_id: modelId,
    }, context(accountA), handlers)).rejects.toMatchObject({ message: 'secret_not_found' });
  });
});
