import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decodeSecretsKey, decryptSecret, encryptSecret } from './secrets.ts';

const key = randomBytes(32);

describe('secrets', () => {
  it('round trips a secret', () => {
    const blob = encryptSecret('page-token-123', key);

    expect(blob.split('|')).toHaveLength(3);
    expect(Buffer.from(blob.split('|')[0] ?? '', 'base64url')).toHaveLength(12);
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
});
