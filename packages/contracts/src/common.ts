import { z } from 'zod';

export const Email = z.string().trim().toLowerCase().pipe(z.email().max(254));

export const Country = z.enum(['MX', 'ES']);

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
