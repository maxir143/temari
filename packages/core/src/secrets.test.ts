import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decodeSecretsKey, decodeSecretsKeys, decryptSecret, encryptSecret } from './secrets.ts';

const key = randomBytes(32);

describe('secrets', () => {
  it('round trips a secret', () => {
    const blob = encryptSecret('page-token-123', key);

    expect(decryptSecret(blob, key)).toBe('page-token-123');
    expect(encryptSecret('page-token-123', key)).not.toBe(blob);
  });

  it('throws on a tampered blob or the wrong key', () => {
    const blob = encryptSecret('page-token-123', key);
    const parts = blob.split('|');
    const tampered = `${parts[0]}|${parts[1]}|${Buffer.from('other').toString('base64url')}`;

    expect(() => decryptSecret(tampered, key)).toThrow();
    expect(() => decryptSecret(blob, randomBytes(32))).toThrow();
    expect(() => decryptSecret('broken', key)).toThrow();
  });

  it('decodes a base64 SECRETS_KEY and rejects a wrong length at startup', () => {
    const encoded = key.toString('base64');

    expect(decodeSecretsKey(encoded)).toEqual(key);
    expect(() => decodeSecretsKey(randomBytes(16).toString('base64'))).toThrow('32 bytes');
    expect(() => decodeSecretsKey(undefined)).toThrow('SECRETS_KEY is required');
  });

  it('decrypts under a keyring regardless of key order', () => {
    const keyA = randomBytes(32);
    const keyB = randomBytes(32);
    const blob = encryptSecret('page-token-123', keyA);

    expect(decryptSecret(blob, [keyB, keyA])).toBe('page-token-123');
  });

  it('encrypts with the first key of a keyring only', () => {
    const keyA = randomBytes(32);
    const keyB = randomBytes(32);
    const blob = encryptSecret('page-token-123', [keyB, keyA]);

    expect(decryptSecret(blob, keyB)).toBe('page-token-123');
    expect(() => decryptSecret(blob, keyA)).toThrow();
  });

  it('fails with one generic error when no key in the ring decrypts', () => {
    const blob = encryptSecret('page-token-123', randomBytes(32));

    expect(() => decryptSecret(blob, [randomBytes(32), randomBytes(32)])).toThrow(
      'secret does not decrypt under any configured key',
    );
  });

  it('decodes current and optional previous keys into a keyring', () => {
    const current = randomBytes(32);
    const previous = randomBytes(32);
    const currentB64 = current.toString('base64');
    const previousB64 = previous.toString('base64');

    expect(decodeSecretsKeys(currentB64, undefined)).toEqual([current]);
    expect(decodeSecretsKeys(currentB64, '')).toEqual([current]);
    expect(decodeSecretsKeys(currentB64, previousB64)).toEqual([current, previous]);
    expect(() => decodeSecretsKeys(undefined, previousB64)).toThrow('SECRETS_KEY is required');
    expect(() => decodeSecretsKeys('short', previousB64)).toThrow('SECRETS_KEY must decode to 32 bytes');
    expect(() => decodeSecretsKeys(currentB64, randomBytes(16).toString('base64'))).toThrow(
      'SECRETS_KEY_PREVIOUS must decode to 32 bytes',
    );
  });
});
