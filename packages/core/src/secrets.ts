import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

export type SecretKey = Buffer | string | readonly Buffer[];

/** Decode the base64 SECRETS_KEY. A wrong length fails at startup, not on first use. */
export function decodeSecretsKey(value: string | undefined): Buffer {
  if (!value) throw new Error('SECRETS_KEY is required');
  const key = Buffer.from(value, 'base64');
  if (key.length !== KEY_BYTES) throw new Error('SECRETS_KEY must decode to 32 bytes');
  return key;
}

/** Decode SECRETS_KEY plus the optional decrypt-only SECRETS_KEY_PREVIOUS into a keyring. */
export function decodeSecretsKeys(current: string | undefined, previous: string | undefined): Buffer[] {
  const currentKey = decodeSecretsKey(current);
  if (!previous) return [currentKey];
  const previousKey = Buffer.from(previous, 'base64');
  if (previousKey.length !== KEY_BYTES) {
    throw new Error('SECRETS_KEY_PREVIOUS must decode to 32 bytes');
  }
  return [currentKey, previousKey];
}

function keyBytes(key: Buffer | string): Buffer {
  const bytes = typeof key === 'string' ? decodeSecretsKey(key) : key;
  if (bytes.length !== KEY_BYTES) throw new Error('secret key must be 32 bytes');
  return bytes;
}

function keyRing(key: SecretKey): Buffer[] {
  if (typeof key === 'string') return [keyBytes(key)];
  if (Array.isArray(key)) {
    if (key.length === 0) throw new Error('secret keyring is empty');
    return key.map(keyBytes);
  }
  return [keyBytes(key as Buffer)];
}

/** AES-256-GCM blob: base64url(iv)|base64url(tag)|base64url(ciphertext). */
export function encryptSecret(plain: string, key: SecretKey): string {
  const [bytes] = keyRing(key) as [Buffer, ...Buffer[]];
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', bytes, iv);
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), ciphertext].map((part) => part.toString('base64url')).join('|');
}

export function decryptSecret(blob: string, key: SecretKey): string {
  const ring = keyRing(key);
  const parts = blob.split('|');
  if (parts.length !== 3) throw new Error('invalid secret blob');
  const decoded = parts.map((part) => Buffer.from(part, 'base64url'));
  const [iv, tag, ciphertext] = decoded as [Buffer, Buffer, Buffer];
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES || ciphertext.length === 0) {
    throw new Error('invalid secret blob');
  }
  for (const bytes of ring) {
    try {
      const decipher = createDecipheriv('aes-256-gcm', bytes, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    } catch {
      // Wrong key: AES-256-GCM authentication failed cleanly, try the next one.
    }
  }
  throw new Error('secret does not decrypt under any configured key');
}
