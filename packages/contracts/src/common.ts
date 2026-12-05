import { z } from 'zod';

export const Email = z.string().trim().toLowerCase().pipe(z.email().max(254));

export const Country = z.enum(['MX', 'ES']);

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
  'connections:write',
  'apikeys:write',
  'webhooks:write',
]);
export type Scope = z.infer<typeof Scope>;

export const LeadSource = z.enum(['meta_lead_ads', 'google_ads', 'csv', 'api', 'inbound_message', 'manual']);

export const ConnectionSource = z.enum([
  'meta_lead_ads', 'google_ads', 'csv', 'api', 'twilio', 'gmail', 'outlook',
]);
export type ConnectionSource = z.infer<typeof ConnectionSource>;

/** Inboxes polled by the one shared mailbox poller. */
export const MailboxSource = z.enum(['gmail', 'outlook']);
export type MailboxSource = z.infer<typeof MailboxSource>;
