import { messageReceiveSimulated } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { isSimulatedAddress } from '../conversations/simulated.ts';
import { accounts, connections, leadContacts, leads } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import type { Handler } from '../pipeline.ts';
import { receiveMessage } from './message-receive.ts';

export const messageReceiveSimulatedHandler: Handler = async (tx, input, ctx) => {
  const parsed = messageReceiveSimulated.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const [account] = await tx
    .select({ country: accounts.country })
    .from(accounts)
    .where(eq(accounts.id, ctx.accountId))
    .limit(1);
  const [lead] = await tx
    .select({ id: leads.id })
    .from(leads)
    .where(and(eq(leads.id, parsed.lead_id), eq(leads.accountId, ctx.accountId)))
    .limit(1);
  if (!account || !lead) throw new CommandError('forbidden');

  const kind = parsed.channel === 'email' ? 'email' : 'phone';
  const contacts = await tx
    .select({ value: leadContacts.value })
    .from(leadContacts)
    .where(and(
      eq(leadContacts.accountId, ctx.accountId),
      eq(leadContacts.leadId, lead.id),
      eq(leadContacts.kind, kind),
    ));
  const address = contacts.find((contact) =>
    isSimulatedAddress(contact.value, parsed.channel, account.country))?.value;
  if (!address) {
    throw new CommandError(
      'invalid_input',
      'Este lead no tiene un contacto de prueba reservado para este canal',
    );
  }

  const [connection] = await tx
    .select({ id: connections.id })
    .from(connections)
    .where(and(
      eq(connections.accountId, ctx.accountId),
      eq(connections.source, 'simulated'),
      eq(connections.status, 'active'),
    ))
    .limit(1);
  if (!connection) {
    throw new CommandError(
      'invalid_input',
      'No hay una conexión simulada activa para esta cuenta',
    );
  }

  return receiveMessage(tx, {
    from: address,
    channel: parsed.channel,
    body: parsed.body,
    provider_message_id: `sim:${newId()}`,
    received_at: new Date().toISOString(),
  }, ctx, connection.id);
};
