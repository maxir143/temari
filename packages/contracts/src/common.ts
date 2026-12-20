import { z } from 'zod';

export const Email = z.string().trim().toLowerCase().pipe(z.email().max(254));

export const Country = z.enum(['MX', 'ES']);

/** Per-account delivery route for login OTP codes. */
export const OtpChannel = z.enum(['log', 'webhook']);
export type OtpChannel = z.infer<typeof OtpChannel>;

/** Per-account first-contact policy: auto starts the conversation, off only answers inbound. */
export const FirstContact = z.enum(['auto', 'off']);
export type FirstContact = z.infer<typeof FirstContact>;

export const LOCALES = ['es-MX', 'es-ES'] as const;
export const Locale = z.enum(LOCALES);
export type Locale = z.infer<typeof Locale>;

export function localeForCountry(country: string): Locale {
  return country === 'ES' ? 'es-ES' : 'es-MX';
}

/**
 * Providers a secret can carry. `openai_compatible` needs `metadata.base_url` and
 * covers every OpenAI-style endpoint; a real new provider is a package plus one
 * worker registry entry.
 */
export const SecretProvider = z.enum(['openai', 'anthropic', 'openai_compatible']);
export type SecretProvider = z.infer<typeof SecretProvider>;

/** A named use of a model in the app. Only `chat` has a consumer today. */
export const ModelSlot = z.enum(['chat', 'images', 'audio', 'transcripts']);
export type ModelSlot = z.infer<typeof ModelSlot>;

/** Non-secret settings that travel with a stored credential (host, from, base URL…). */
export const SecretMetadata = z.record(
  z.string().max(40),
  z.union([z.string().max(500), z.number(), z.boolean()]),
).refine((value) => Object.keys(value).length <= 12);
export type SecretMetadata = z.infer<typeof SecretMetadata>;

/** Grants on an API key. Intersected with the creator's role at authentication. */
export const Scope = z.enum([
  'leads:write',
  'leads:read',
  'properties:write',
  'properties:read',
  'connections:write',
  'apikeys:write',
  'webhooks:write',
]);
export type Scope = z.infer<typeof Scope>;

/** Where a lead came from. A conversation channel is also a lead source. */
export const LeadSource = z.enum(['csv', 'api', 'manual', 'whatsapp', 'sms', 'email']);
export type LeadSource = z.infer<typeof LeadSource>;

/** Speakers of inventory facts. A property can hold refs from several sources after a merge. */
export const PropertySource = z.enum(['manual', 'api', 'csv']);
export type PropertySource = z.infer<typeof PropertySource>;

export const OperationType = z.enum(['sale', 'rental']);
export type OperationType = z.infer<typeof OperationType>;

/** `group` specs belong to the parent building; `unit` specs belong to the property itself. */
export const SpecScope = z.enum(['unit', 'group']);
export type SpecScope = z.infer<typeof SpecScope>;

export const PropertyMetadata = z.record(
  z.string().max(40),
  z.union([z.string().max(500), z.number(), z.boolean()]),
).refine((value) => Object.keys(value).length <= 12);
export type PropertyMetadata = z.infer<typeof PropertyMetadata>;

export const PropertyLabels = z.record(z.string().max(40), z.string().max(120))
  .refine((value) => Object.keys(value).length <= 8);
export type PropertyLabels = z.infer<typeof PropertyLabels>;

export const ConnectionSource = z.enum(['csv', 'api']);
export type ConnectionSource = z.infer<typeof ConnectionSource>;
/** Read-side sources: creates stay api|csv, but vendors can ingest on every channel. */
export const ConnectionSourceRead = z.enum(['csv', 'api', 'whatsapp', 'sms', 'email']);
export type ConnectionSourceRead = z.infer<typeof ConnectionSourceRead>;
