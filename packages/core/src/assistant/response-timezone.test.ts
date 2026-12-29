import { describe, expect, it } from 'vitest';
import { resolveResponseTimezone } from './response-timezone.ts';

const account = 'America/Mexico_City';

describe('resolveResponseTimezone', () => {
  it('prefers the chat, then the agent, then the calendar, then the account', () => {
    const all = { chat: 'Europe/Paris', agent: 'Europe/Madrid', calendar: 'America/Cancun', account };
    expect(resolveResponseTimezone(all)).toBe('Europe/Paris');
    expect(resolveResponseTimezone({ ...all, chat: null })).toBe('Europe/Madrid');
    expect(resolveResponseTimezone({ ...all, chat: null, agent: null })).toBe('America/Cancun');
    expect(resolveResponseTimezone({ ...all, chat: null, agent: null, calendar: null })).toBe(account);
  });
});
