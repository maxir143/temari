import { Email } from '@temari/contracts';
import { parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js/min';

export function normalizePhone(raw: string, country: string): string | null {
  const parsed = parsePhoneNumberFromString(raw, country as CountryCode);
  if (!parsed) return null;

  // MX legacy: +52 1 55 1234 5678 is the same number as +52 55 1234 5678,
  // but libphonenumber-js rejects the 11-digit national number.
  if (
    parsed.country === 'MX' &&
    parsed.nationalNumber.length === 11 &&
    parsed.nationalNumber.startsWith('1')
  ) {
    const repaired = parsePhoneNumberFromString(
      `+52${parsed.nationalNumber.slice(1)}`,
      'MX',
    );
    return repaired?.isValid() ? repaired.number : null;
  }

  return parsed.isValid() ? parsed.number : null;
}

export function normalizeEmail(raw: string): string | null {
  const result = Email.safeParse(raw);
  return result.success ? result.data : null;
}
