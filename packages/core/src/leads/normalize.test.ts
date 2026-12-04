import { describe, expect, it } from 'vitest';
import { normalizeEmail, normalizePhone } from './normalize.ts';

describe('normalizePhone', () => {
  it('normalizes MX legacy variants to the same E.164 number', () => {
    const expected = '+525512345678';
    expect(normalizePhone('+52 1 55 1234 5678', 'MX')).toBe(expected);
    expect(normalizePhone('+52 55 1234 5678', 'MX')).toBe(expected);
    expect(normalizePhone('55 1234 5678', 'MX')).toBe(expected);
  });

  it('normalizes an ES national number', () => {
    expect(normalizePhone('612 345 678', 'ES')).toBe('+34612345678');
  });

  it('rejects junk', () => {
    expect(normalizePhone('not a phone', 'MX')).toBeNull();
  });
});

describe('normalizeEmail', () => {
  it('trims and lowercases', () => {
    expect(normalizeEmail('  Ana@Example.COM ')).toBe('ana@example.com');
  });

  it('rejects junk', () => {
    expect(normalizeEmail('not an email')).toBeNull();
  });
});
