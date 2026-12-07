import { z } from 'zod';
import { Email, MailboxSource } from '../common.ts';

const E164 = z.string().regex(/^\+[1-9]\d{1,14}$/);
// A Microsoft deltaLink is a full Graph URL, not a short history id.
const Cursor = z.string().trim().min(1).max(2048);
const LeaseSource = z.enum(['gmail', 'outlook', 'easybroker']);
const EasyBrokerBaseUrl = z.enum([
  'https://api.easybroker.com/v1',
  'https://api.stagingeb.com/v1',
]);

/** Internal: store one encrypted EasyBroker key per account. */
export const connectionLinkEasyBroker = {
  name: 'connection.link_easybroker',
  input: z.object({
    name: z.string().trim().min(1).max(80).default('EasyBroker'),
    api_key: z.string().trim().min(1).max(500),
    base_url: EasyBrokerBaseUrl.optional(),
  }),
  output: z.object({ connection_id: z.uuid() }),
} as const;

export const connectionCreate = {
  name: 'connection.create',
  input: z.object({
    source: z.enum(['google_ads', 'api', 'easybroker', 'simulated']),
    name: z.string().trim().min(1).max(80),
  }),
  output: z.object({ connection_id: z.uuid(), secret: z.string() }),
} as const;

/** Internal: the Meta OAuth callback in apps/api/src/connect/meta.ts calls this with an encrypted page token. */
export const connectionLinkMetaPage = {
  name: 'connection.link_meta_page',
  input: z.object({
    page_id: z.string().trim().min(1).max(200),
    page_name: z.string().trim().min(1).max(200),
    credentials: z.string().min(1),
  }),
  output: z.object({ connection_id: z.uuid() }),
} as const;

/**
 * Internal: claim the next due mailbox for a bounded time. One SQL statement
 * selects and leases the row, so two workers can never poll the same inbox.
 */
export const connectionLeaseMailbox = {
  name: 'connection.lease_mailbox',
  input: z.object({
    owner: z.string().trim().min(1).max(200),
    lease_seconds: z.number().int().min(1).max(86_400).default(300),
    sources: z.array(LeaseSource).min(1).default(['gmail', 'outlook']),
  }),
  output: z.object({
    connection_id: z.uuid(),
    account_id: z.uuid(),
    source: LeaseSource,
    cursor: Cursor.nullable(),
  }).nullable(),
} as const;

/** Internal: commit a cursor only while the poller still holds the lease. */
export const connectionSetCursor = {
  name: 'connection.set_cursor',
  input: z.object({
    connection_id: z.uuid(),
    owner: z.string().trim().min(1).max(200),
    expected_cursor: Cursor.nullable(),
    cursor: Cursor,
  }),
  output: z.object({ updated: z.boolean() }),
} as const;

/** Internal: give the mailbox back for the next poll before the lease expires. */
export const connectionReleaseLease = {
  name: 'connection.release_lease',
  input: z.object({
    connection_id: z.uuid(),
    owner: z.string().trim().min(1).max(200),
  }),
  output: z.object({ released: z.boolean() }),
} as const;

/** Disable a source or channel. The worker also disables a mailbox on an invalid grant. */
export const connectionDisable = {
  name: 'connection.disable',
  input: z.object({
    connection_id: z.uuid(),
    // A worker only disables the credential that actually failed; relink races are benign.
    expected_credentials: z.string().optional(),
  }),
  output: z.object({ disabled: z.boolean() }),
} as const;

/** Internal: upsert a broker mailbox connection after Gmail or Outlook OAuth. Credentials arrive encrypted. */
export const connectionLinkEmail = {
  name: 'connection.link_email',
  input: z.object({
    source: MailboxSource.default('gmail'),
    email: Email,
    name: z.string().trim().min(1).max(80).optional(),
    credentials: z.string().min(1),
    cursor: Cursor.optional(),
    // Only the connect callback sets this: a token refresh must not revive a disabled mailbox.
    status: z.literal('active').optional(),
  }),
  output: z.object({ connection_id: z.uuid() }),
} as const;

/** One Twilio subaccount per Temari account, with at least one sender number. */
export const connectionConnectTwilio = {
  name: 'connection.connect_twilio',
  input: z.object({
    name: z.string().trim().min(1).max(80),
    account_sid: z.string().regex(/^AC[0-9a-f]{32}$/),
    auth_token: z.string().min(1).max(200),
    whatsapp_from: E164.optional(),
    sms_from: E164.optional(),
  }).refine(
    (value) => Boolean(value.whatsapp_from || value.sms_from),
    { message: 'at least one sender is required' },
  ),
  output: z.object({ connection_id: z.uuid() }),
} as const;
