export const TWILIO_LOCALES = ['es-MX', 'es-ES'] as const;
export type TwilioLocale = (typeof TWILIO_LOCALES)[number];

export type TwilioTemplate = { contentSid: string };
export type TwilioTemplates = Record<string, Partial<Record<TwilioLocale, TwilioTemplate>>>;

/** Content SIDs per template key and locale, e.g. {"welcome":{"es-MX":{"contentSid":"HX..."}}}. */
export function loadTemplates(json: string | undefined = process.env.TWILIO_TEMPLATES): TwilioTemplates {
  if (!json || json.trim() === '') return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error('invalid TWILIO_TEMPLATES');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('invalid TWILIO_TEMPLATES');
  }
  const templates: TwilioTemplates = {};
  for (const [key, locales] of Object.entries(parsed)) {
    if (!key || !locales || typeof locales !== 'object' || Array.isArray(locales)) {
      throw new Error('invalid TWILIO_TEMPLATES');
    }
    const entry: Partial<Record<TwilioLocale, TwilioTemplate>> = {};
    for (const [locale, value] of Object.entries(locales)) {
      if (!TWILIO_LOCALES.includes(locale as TwilioLocale) || !value
        || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('invalid TWILIO_TEMPLATES');
      }
      const sid = (value as { contentSid?: unknown }).contentSid;
      if (typeof sid !== 'string' || !/^[A-Za-z0-9_-]+$/.test(sid)) {
        throw new Error('invalid TWILIO_TEMPLATES');
      }
      entry[locale as TwilioLocale] = { contentSid: sid };
    }
    templates[key] = entry;
  }
  return templates;
}

export const TEMPLATES: TwilioTemplates = loadTemplates();

export function localeForCountry(country: string): TwilioLocale {
  return country === 'ES' ? 'es-ES' : 'es-MX';
}

/** A missing template or locale is a configuration error, never a retryable provider failure. */
export function resolveTemplate(
  templateKey: string,
  locale: TwilioLocale,
  templates: TwilioTemplates = TEMPLATES,
): TwilioTemplate {
  const template = templates[templateKey]?.[locale];
  if (!template) throw new Error('twilio template unavailable');
  return template;
}
