import { leadContactSave } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { leadContacts, leads } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import { pickPrimaryContacts } from '../leads/contacts.ts';
import { normalizeEmail } from '../leads/normalize.ts';
import type { Handler } from '../pipeline.ts';
import { assertAssistantStateAllows, assertLeadStageOpen } from './appointment-shared.ts';

const ACTOR_TYPES = ['assistant', 'api_key', 'operator'] as const;

type ContactStatus = 'saved' | 'unchanged';
type NameStatus = ContactStatus | 'kept';

export const leadContactSaveHandler: Handler = async (tx, input, ctx) => {
  const parsed = leadContactSave.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!(ACTOR_TYPES as readonly string[]).includes(ctx.actor.type)) {
    throw new CommandError('forbidden');
  }
  const accountId = ctx.accountId;

  const [lead] = await tx
    .select({
      id: leads.id,
      name: leads.name,
      refSource: leads.refSource,
      refId: leads.refId,
      stage: leads.stage,
      assistantState: leads.assistantState,
    })
    .from(leads)
    .where(and(eq(leads.id, parsed.lead_id), eq(leads.accountId, accountId)))
    .limit(1)
    .for('update');
  if (!lead) throw new CommandError('invalid_input', 'lead not found');

  if (ctx.actor.type === 'assistant') {
    assertLeadStageOpen(lead);
    assertAssistantStateAllows(lead, true);
  }

  // Only the assistant's own edit correction replaces a stored value; anything else a person recorded stays.
  const correction = ctx.actor.type === 'assistant' ? ctx.contactCorrection : undefined;
  let nameStatus: NameStatus | undefined;
  let savedName: string | null = null;
  if (parsed.name !== undefined) {
    const current = lead.name ?? '';
    if (current === parsed.name) {
      nameStatus = 'unchanged';
    } else if (current.trim() === '' || (correction?.name !== undefined && current === correction.name)) {
      nameStatus = 'saved';
      savedName = parsed.name;
    } else {
      nameStatus = 'kept';
    }
  }

  let emailStatus: ContactStatus | undefined;
  let savedEmail: string | null = null;
  let pendingEmail: { value: string; isPrimary: boolean } | null = null;
  let replacedEmailId: string | null = null;
  if (parsed.email !== undefined) {
    const email = normalizeEmail(parsed.email);
    if (email === null) throw new CommandError('invalid_input', 'invalid email');
    const stored = await tx
      .select({ id: leadContacts.id, kind: leadContacts.kind, value: leadContacts.value, isPrimary: leadContacts.isPrimary })
      .from(leadContacts)
      .where(and(
        eq(leadContacts.accountId, accountId),
        eq(leadContacts.leadId, lead.id),
        eq(leadContacts.kind, 'email'),
      ));
    if (stored.some((contact) => contact.value === email)) {
      emailStatus = 'unchanged';
    } else {
      const [holder] = await tx
        .select({ leadId: leadContacts.leadId })
        .from(leadContacts)
        .where(and(
          eq(leadContacts.accountId, accountId),
          eq(leadContacts.kind, 'email'),
          eq(leadContacts.value, email),
        ))
        .limit(1);
      if (holder && holder.leadId !== lead.id) {
        throw new CommandError('invalid_input', 'contact_taken');
      }
      if (holder) {
        emailStatus = 'unchanged';
      } else {
        // A corrected email takes the stored row it replaces, so its primary flag stays.
        const replaced = correction?.email === undefined
          ? undefined
          : stored.find((contact) => contact.value === correction.email);
        if (replaced) {
          replacedEmailId = replaced.id;
          pendingEmail = { value: email, isPrimary: replaced.isPrimary };
        } else {
          const contact = { kind: 'email' as const, value: email };
          const primary = pickPrimaryContacts(stored, [contact]);
          pendingEmail = { value: email, isPrimary: primary.has(contact) };
        }
      }
    }
  }

  if (pendingEmail !== null && replacedEmailId !== null) {
    await tx.update(leadContacts)
      .set({ value: pendingEmail.value })
      .where(and(eq(leadContacts.id, replacedEmailId), eq(leadContacts.accountId, accountId)));
    emailStatus = 'saved';
    savedEmail = pendingEmail.value;
  } else if (pendingEmail !== null) {
    const [inserted] = await tx
      .insert(leadContacts)
      .values({
        id: newId(),
        accountId,
        leadId: lead.id,
        kind: 'email',
        value: pendingEmail.value,
        label: null,
        isPrimary: pendingEmail.isPrimary,
      })
      .onConflictDoNothing({
        target: [leadContacts.accountId, leadContacts.kind, leadContacts.value],
      })
      .returning({ id: leadContacts.id });
    if (inserted) {
      emailStatus = 'saved';
      savedEmail = pendingEmail.value;
    } else {
      const [holder] = await tx
        .select({ leadId: leadContacts.leadId })
        .from(leadContacts)
        .where(and(
          eq(leadContacts.accountId, accountId),
          eq(leadContacts.kind, 'email'),
          eq(leadContacts.value, pendingEmail.value),
        ))
        .limit(1);
      if (holder && holder.leadId !== lead.id) {
        throw new CommandError('invalid_input', 'contact_taken');
      }
      emailStatus = 'unchanged';
    }
  }

  if (savedName !== null) {
    await tx.update(leads)
      .set({ name: savedName, updatedAt: new Date() })
      .where(eq(leads.id, lead.id));
  }

  const changed = savedName !== null || savedEmail !== null;
  return {
    output: {
      lead_id: lead.id,
      ...(nameStatus === undefined ? {} : { name: nameStatus }),
      ...(emailStatus === undefined ? {} : { email: emailStatus }),
    },
    events: changed
      ? [{
          type: 'temari.lead.contact_saved.v1',
          accountId,
          subject: `lead/${lead.id}`,
          data: {
            lead_id: lead.id,
            ref_source: lead.refSource,
            ref_id: lead.refId,
            name: savedName,
            email: savedEmail,
          },
        }]
      : [],
  };
};
