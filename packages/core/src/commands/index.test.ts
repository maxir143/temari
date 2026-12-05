import { commands } from '@temari/contracts';
import { describe, expect, it } from 'vitest';
import { createDefaultHandlers } from './index.ts';

const secretsKey = Buffer.alloc(32, 1);

describe('createDefaultHandlers', () => {
  it('builds one configured handler per command', () => {
    const handlers = createDefaultHandlers({ secretsKey });
    expect(Object.keys(handlers).sort()).toEqual(Object.keys(commands).sort());
  });
});
