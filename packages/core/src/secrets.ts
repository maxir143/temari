import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

export type SecretKey = Buffer | string;

/** Decode the base64 SECRETS_KEY. A wrong length fails at startup, not on first use. */
export function decodeSecretsKey(value: string | undefined): Buffer {
  if (!value) throw new Error('SECRETS_KEY is required');
  const key = Buffer.from(value, 'base64');
  if (key.length !== KEY_BYTES) throw new Error('SECRETS_KEY must decode to 32 bytes');
  return key;
}

function keyBytes(key: SecretKey): Buffer {
  const bytes = typeof key === 'string' ? decodeSecretsKey(key) : key;
  if (bytes.length !== KEY_BYTES) throw new Error('secret key must be 32 bytes');
  return bytes;
}

/** AES-256-GCM blob: base64url(iv)|base64url(tag)|base64url(ciphertext). */
export function encryptSecret(plain: string, key: SecretKey): string {
  const bytes = keyBytes(key);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', bytes, iv);
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), ciphertext].map((part) => part.toString('base64url')).join('|');
}

export function decryptSecret(blob: string, key: SecretKey): string {
  const bytes = keyBytes(key);
  const parts = blob.split('|');
  if (parts.length !== 3) throw new Error('invalid secret blob');
  const decoded = parts.map((part) => Buffer.from(part, 'base64url'));
  const [iv, tag, ciphertext] = decoded as [Buffer, Buffer, Buffer];
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES || ciphertext.length === 0) {
    throw new Error('invalid secret blob');
  }
  const decipher = createDecipheriv('aes-256-gcm', bytes, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}
