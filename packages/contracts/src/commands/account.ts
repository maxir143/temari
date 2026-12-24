import { z } from 'zod';
import {
  Country, Email, FirstContact, HumanReply, MetadataPatch, RefId, RefSource, withRefPair,
} from '../common.ts';

/** Per-account lead ref policy: `first` keeps the creating ref, `latest` takes the last ingest's. */
export const LeadRefPolicy = z.enum(['first', 'latest']);
export type LeadRefPolicy = z.infer<typeof LeadRefPolicy>;

/** Operator only: creates the account and returns its owner key once. */
export const accountCreate = {
  name: 'account.create',
  description: 'Call to onboard a new brokerage or independent agent (Account). Returns the owner API key with all scopes once; a duplicate email is rejected as a conflict.',
  input: withRefPair(z.object({
    email: Email,
    name: z.string().trim().min(1).max(120),
    country: Country,
    timezone: z.string().min(1),
    ref_source: RefSource.optional(),
    ref_id: RefId.optional(),
    metadata: MetadataPatch.optional(),
  })),
  output: z.object({
    account_id: z.uuid(),
    api_key: z.string(),
    api_key_id: z.uuid(),
  }),
} as const;

/** Owner/admin only through the connections:write scope. */
export const accountFirstContactSet = {
  name: 'account.first_contact_set',
  description: 'Call to switch whether new leads get the opening assistant message. `off` is the default, and replies to inbound messages always run regardless of this setting.',
  input: z.object({ setting: FirstContact }),
  output: z.object({ setting: FirstContact }),
} as const;

/** Owner/admin only through the connections:write scope. */
export const accountHumanReplySet = {
  name: 'account.human_reply_set',
  description: 'Call to choose what a human reply or email does to an active assistant: `stop_assistant` hands the lead over automatically, `require_stop` refuses the send until a human stops it first.',
  input: z.object({ setting: HumanReply }),
  output: z.object({ setting: HumanReply }),
} as const;

/** Owner/admin only through the connections:write scope. */
export const accountLeadRefPolicySet = {
  name: 'account.lead_ref_policy_set',
  description: 'Call to choose which Ref survives later ingests for a lead: `first` keeps the creating one, `latest` takes the most recent. Only future ingests are affected.',
  input: z.object({ policy: LeadRefPolicy }),
  output: z.object({ policy: LeadRefPolicy }),
} as const;

/** Owner/admin only through the connections:write scope. */
export const accountVisitCapacitySet = {
  name: 'account.visit_capacity_set',
  description: 'Call to change how many scheduled appointments may overlap for the Account (1-50, default 1). Existing bookings are not moved.',
  input: z.object({ visit_capacity: z.int().min(1).max(50) }),
  output: z.object({ visit_capacity: z.int() }),
} as const;
