import type { Context } from 'hono';
import { timingSafeEqual } from 'node:crypto';

/** The session cookie is gone: the only credentials are the operator key and account API keys. */
export function bearerToken(c: Context): string | null {
  return /^Bearer (\S+)$/.exec(c.req.header('Authorization') ?? '')?.[1] ?? null;
}

/** Constant-time comparison; an empty or unset OPERATOR_KEY disables operator access. */
export function isOperatorKey(presented: string, operatorKey: string | undefined): boolean {
  if (!operatorKey) return false;
  const presentedBytes = Buffer.from(presented);
  const operatorBytes = Buffer.from(operatorKey);
  return presentedBytes.length === operatorBytes.length
    && timingSafeEqual(presentedBytes, operatorBytes);
}
