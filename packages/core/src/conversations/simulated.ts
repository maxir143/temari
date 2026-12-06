import type { MessageChannel } from '@temari/contracts';
import { parsePhoneNumberFromString } from 'libphonenumber-js/min';
import { normalizeEmail, normalizePhone } from '../leads/normalize.ts';

/**
 * Safety gate for the production-available simulated chat channel. Only these
 * reserved test contacts can receive or send through a `simulated` connection.
 * example.com is the globally reserved documentation/test email domain.
 */
const TEST_EMAIL_DOMAIN = 'example.com';
const TEST_MX_NATIONAL_NUMBER = /^555555\d{4}$/;

export function isSimulatedAddress(
  raw: string,
  channel: MessageChannel,
  country: string,
): boolean {
  if (channel === 'email') {
    const email = normalizeEmail(raw);
    if (!email) return false;
    return email.slice(email.lastIndexOf('@') + 1) === TEST_EMAIL_DOMAIN;
  }

  if (country !== 'MX') return false;
  const normalized = normalizePhone(raw, country);
  if (!normalized) return false;
  const parsed = parsePhoneNumberFromString(normalized);
  return parsed?.country === 'MX' && TEST_MX_NATIONAL_NUMBER.test(parsed.nationalNumber);
}
