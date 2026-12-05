import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { decodeCursor, encodeCursor, requireCursor } from './cursor.ts';

const Cursor = z.object({ id: z.uuid() });
const id = '01a2440f-a70f-73a6-9b9f-f9f1f96c267a';

describe('query cursors', () => {
  it('round-trips an opaque cursor', () => {
    expect(decodeCursor(Cursor, encodeCursor({ id }))).toEqual({ id });
  });

  it('rejects malformed cursors without throwing in soft mode', () => {
    expect(decodeCursor(Cursor, Buffer.from('not json').toString('base64url'))).toBeNull();
    expect(decodeCursor(Cursor, encodeCursor({ id: 'nope' }))).toBeNull();
  });

  it('throws the same invalid input error in strict mode', () => {
    expect(() => requireCursor(Cursor, 'broken')).toThrowError('invalid cursor');
  });
});
