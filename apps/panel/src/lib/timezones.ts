export type CountryCode = 'MX' | 'ES';

export const defaultTimezone: Record<CountryCode, string> = {
  MX: 'America/Mexico_City',
  ES: 'Europe/Madrid',
};

export const timezones: Record<CountryCode, { value: string; label: string }[]> = {
  MX: [
    { value: 'America/Mexico_City', label: 'Ciudad de México' },
    { value: 'America/Monterrey', label: 'Monterrey' },
    { value: 'America/Tijuana', label: 'Tijuana' },
    { value: 'America/Hermosillo', label: 'Hermosillo' },
    { value: 'America/Mazatlan', label: 'Mazatlán' },
    { value: 'America/Merida', label: 'Mérida' },
    { value: 'America/Cancun', label: 'Cancún' },
    { value: 'America/Chihuahua', label: 'Chihuahua' },
  ],
  ES: [
    { value: 'Europe/Madrid', label: 'Madrid' },
    { value: 'Atlantic/Canary', label: 'Islas Canarias' },
    { value: 'Africa/Ceuta', label: 'Ceuta' },
  ],
};
