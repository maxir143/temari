import { z } from 'zod';

export const Email = z.string().trim().toLowerCase().pipe(z.email().max(254));

export const Country = z.enum(['MX', 'ES']);

export const LOCALES = ['es-MX', 'es-ES'] as const;
export const Locale = z.enum(LOCALES);
export type Locale = z.infer<typeof Locale>;

export function localeForCountry(country: string): Locale {
  return country === 'ES' ? 'es-ES' : 'es-MX';
}

/** Providers we can build a model from today; the registry stays open to more. */
export const SecretProvider = z.enum(['openai']);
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

export const LeadSource = z.enum([
  'meta_lead_ads', 'google_ads', 'csv', 'api', 'inbound_message', 'manual', 'easybroker',
]);

/** Speakers of inventory facts. A property can hold refs from several sources after a merge. */
export const PropertySource = z.enum(['manual', 'api', 'csv', 'easybroker']);
export type PropertySource = z.infer<typeof PropertySource>;

/** The only construction kinds in the domain. Subclasses are free text, not new entity types. */
export const PropertyKind = z.enum(['terrain', 'house', 'building', 'unit']);
export type PropertyKind = z.infer<typeof PropertyKind>;

export const PropertyStatus = z.enum(['draft', 'available', 'reserved', 'closed']);
export type PropertyStatus = z.infer<typeof PropertyStatus>;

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

export const ConnectionSource = z.enum([
  'meta_lead_ads', 'google_ads', 'csv', 'api', 'twilio', 'gmail', 'outlook', 'easybroker',
  'simulated',
]);
export type ConnectionSource = z.infer<typeof ConnectionSource>;

/** Inboxes polled by the one shared mailbox poller. */
export const MailboxSource = z.enum(['gmail', 'outlook']);
export type MailboxSource = z.infer<typeof MailboxSource>;
