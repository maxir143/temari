import { describe, expect, it } from 'vitest';
import { isSimulatedAddress } from './simulated.ts';

describe('isSimulatedAddress', () => {
  it.each([
    'operator@example.com',
    'OPERATOR@EXAMPLE.COM',
  ])('accepts reserved email domain for %s', (value) => {
    expect(isSimulatedAddress(value, 'email', 'MX')).toBe(true);
  });

  it.each([
    '+52 55 5555 5501',
    '55 5555 5501',
    '+525555555501',
  ])('accepts reserved MX phone for %s', (value) => {
    expect(isSimulatedAddress(value, 'whatsapp', 'MX')).toBe(true);
    expect(isSimulatedAddress(value, 'sms', 'MX')).toBe(true);
  });

  it.each([
    ['ana@test.temari.com', 'email', 'MX'],
    ['operator@example.com.mx', 'email', 'MX'],
    ['+52 55 1234 5678', 'whatsapp', 'MX'],
    ['+52 55 5512 3456', 'whatsapp', 'MX'],
    ['+52 55 5555 5501', 'sms', 'ES'],
  ] as const)('rejects ordinary contact %s on %s in %s', (value, channel, country) => {
    expect(isSimulatedAddress(value, channel, country)).toBe(false);
  });
});
