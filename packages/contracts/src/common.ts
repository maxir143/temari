import { z } from 'zod';
import { LIMITS } from './limits.ts';

export const Email = z.string().trim().toLowerCase().pipe(z.email().max(254));

export const Country = z.enum(['MX', 'ES']);

/** Language an agent or lead writes in. */
export const Language = z.enum(['es', 'en']);
export type Language = z.infer<typeof Language>;

/** Visit formats: at a property or by video call. */
export const MeetingMode = z.enum(['in_person', 'online']);
export type MeetingMode = z.infer<typeof MeetingMode>;

/** Host-defined tag on a property (for example `fractional`); a unit also carries its parent's tags. */
export const PropertyTag = z.string().regex(/^[a-z0-9_-]{1,40}$/);
export type PropertyTag = z.infer<typeof PropertyTag>;

/** Per-account first-contact policy: auto starts the conversation, off only answers inbound. */
export const FirstContact = z.enum(['auto', 'off']);
export type FirstContact = z.infer<typeof FirstContact>;

/** What a human reply or email does to an active assistant: stop it or require an explicit stop first. */
export const HumanReply = z.enum(['stop_assistant', 'require_stop']);
export type HumanReply = z.infer<typeof HumanReply>;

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

/** Rights are exactly the key's stored scopes. */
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

export const OperationType = z.enum(['sale', 'rental']);
export type OperationType = z.infer<typeof OperationType>;

/** `group` specs belong to the parent building; `unit` specs belong to the property itself. */
export const SpecScope = z.enum(['unit', 'group']);
export type SpecScope = z.infer<typeof SpecScope>;

export const PropertyLabels = z.record(z.string().max(40), z.string().max(120))
  .refine((value) => Object.keys(value).length <= 8);
export type PropertyLabels = z.infer<typeof PropertyLabels>;

export const ConnectionSource = z.enum(['csv', 'api']);
export type ConnectionSource = z.infer<typeof ConnectionSource>;
/** Read-side sources: the same two local sources as creation. */
export const ConnectionSourceRead = z.enum(['csv', 'api']);
export type ConnectionSourceRead = z.infer<typeof ConnectionSourceRead>;

/** UTF-8 byte length of the serialized metadata object; cap is 16 KB per entity. */
const metadataFits = (value: Record<string, unknown>) => {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).length <= LIMITS.metadataBytes;
  } catch {
    return false;
  }
};

const jsonRoundTrips = (value: Record<string, unknown>) => {
  try {
    JSON.parse(JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
};

/** Opaque host metadata bag; any JSON object up to 16 KB serialized. */
export const Metadata = z.record(z.string(), z.unknown())
  .refine(jsonRoundTrips, { message: 'metadata is not JSON serializable' })
  .refine(metadataFits, { message: 'metadata exceeds 16 KB' });
export type Metadata = z.infer<typeof Metadata>;

/** Shallow-merge patch: `null` deletes a key, absent keys stay. */
export const MetadataPatch = Metadata;
export type MetadataPatch = z.infer<typeof MetadataPatch>;

export const RefSource = z.string().trim().min(1).max(60);
export type RefSource = z.infer<typeof RefSource>;

export const RefId = z.string().trim().min(1).max(200);
export type RefId = z.infer<typeof RefId>;

/** Both-or-neither ref fields; one issue message and path on every write path. */
export function withRefPair<T extends z.ZodType<{ ref_source?: string; ref_id?: string }>>(schema: T) {
  return schema.refine(
    (value) => (value.ref_source === undefined) === (value.ref_id === undefined),
    { message: 'ref_source and ref_id must be sent together', path: ['ref_id'] },
  );
}

export const MetadataEntity = z.enum([
  'lead', 'property', 'project', 'zone', 'activity', 'message', 'account',
]);
export type MetadataEntity = z.infer<typeof MetadataEntity>;
