import { z } from 'zod';
import { CommandError } from '../errors.ts';

/** Opaque cursor: base64url JSON, never a raw database value. */
export function encodeCursor(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function parse(raw: string): unknown {
  try {
    return JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

export function decodeCursor<T extends z.ZodType>(schema: T, raw: string): z.output<T> | null {
  const result = schema.safeParse(parse(raw));
  return result.success ? result.data : null;
}

export function requireCursor<T extends z.ZodType>(schema: T, raw: string): z.output<T> {
  const cursor = decodeCursor(schema, raw);
  if (!cursor) throw new CommandError('invalid_input', 'invalid cursor');
  return cursor;
}
