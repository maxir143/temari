import { Scope, type SecretProvider } from '@temari/contracts';
import type { CommandName } from '@temari/contracts';
import type { Faker } from '@faker-js/faker';
import { sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { outbox } from '../db/schema.ts';
import { withSystem } from '../db/scope.ts';
import { createSecretSetHandler } from '../commands/secret-set.ts';
import { modelSlotSetHandler } from '../commands/model-slot-set.ts';
import { executeCommand, type CommandContext } from '../pipeline.ts';
import type { SecretKey } from '../secrets.ts';

export type Country = 'MX' | 'ES';

/** What every factory needs. `accountId` and `userId` exist once `createAccount` has run. */
export type SeedContext = {
  db: Db;
  faker: Faker;
  country: Country;
  accountId: string;
  userId: string;
  timezone: string;
};

const COUNTRY = {
  MX: { currency: 'MXN', mobile: ['+5255', '+5233', '+5281'] },
  ES: { currency: 'EUR', mobile: ['+346', '+347'] },
} as const;

const SCOPES = Scope.options;

export type SeedModel = {
  provider: SecretProvider;
  apiKey: string;
  modelId: string;
  baseUrl?: string;
};

function commandContext(ctx: SeedContext): CommandContext {
  return {
    accountId: ctx.accountId,
    actor: { type: 'user', id: ctx.userId },
    correlationId: 'seed',
    scopes: [...SCOPES],
  };
}

function run(ctx: SeedContext, name: CommandName, input: unknown): Promise<any> {
  return executeCommand(ctx.db, name, input, commandContext(ctx));
}

/** Binds the seeded account's chat slot to the given provider key through the commands. */
export async function setChatModel(ctx: SeedContext, model: SeedModel, secretsKey: SecretKey): Promise<void> {
  const handlers = {
    'secret.set': createSecretSetHandler({ secretsKey }),
    'model_slot.set': modelSlotSetHandler,
  };
  const commandCtx = commandContext(ctx);
  const secret = await executeCommand(ctx.db, 'secret.set', {
    provider: model.provider,
    label: 'assistant',
    value: model.apiKey,
    metadata: model.baseUrl ? { base_url: model.baseUrl } : {},
  }, commandCtx, handlers) as { secret_id: string };
  await executeCommand(ctx.db, 'model_slot.set', {
    slot: 'chat',
    secret_id: secret.secret_id,
    model_id: model.modelId,
  }, commandCtx, handlers);
}

export type AccountHandle = { accountId: string; userId: string; name: string; email: string; country: Country; timezone: string };

/** Signs up through the OTP commands, like a person on the panel; the code is read from the outbox. */
export async function createAccount(
  db: Db,
  faker: Faker,
  input: {
    email: string;
    country: Country;
    timezone: string;
    ref_source?: string;
    ref_id?: string;
    metadata?: Record<string, unknown>;
  },
): Promise<AccountHandle> {
  const system = { accountId: null, actor: { type: 'system', id: 'seed' }, correlationId: 'seed' } as const;
  await executeCommand(db, 'auth.otp_request', { email: input.email }, system);
  const [row] = await withSystem(db, (tx) => tx
    .select({ envelope: outbox.envelope })
    .from(outbox)
    .where(sql`${outbox.type} = 'temari.auth.otp_requested.v1' and ${outbox.envelope}->'data'->>'email' = ${input.email}`)
    .orderBy(sql`${outbox.id} desc`)
    .limit(1));
  const code = (row?.envelope as { data: { code: string } } | undefined)?.data.code;
  if (!code) throw new Error(`no otp emitted for ${input.email}`);
  const name = faker.company.name();
  const verified = await executeCommand(db, 'auth.otp_verify', {
    email: input.email,
    code,
    account: {
      name,
      country: input.country,
      timezone: input.timezone,
      ...(input.ref_source === undefined ? {} : { ref_source: input.ref_source }),
      ...(input.ref_id === undefined ? {} : { ref_id: input.ref_id }),
      ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
    },
  }, system) as { account_id: string; user_id: string };
  return { accountId: verified.account_id, userId: verified.user_id, name, ...input };
}

/** Sets the account's first-contact policy through the command, like the panel does. */
export async function setFirstContact(ctx: SeedContext, setting: 'auto' | 'off' = 'auto'): Promise<void> {
  await run(ctx, 'account.first_contact_set', { setting });
}

export type ProjectHandle = { projectId: string; name: string };

export async function createProject(
  ctx: SeedContext,
  overrides: {
    name?: string;
    ref_source?: string;
    ref_id?: string;
    metadata?: Record<string, unknown>;
  } = {},
): Promise<ProjectHandle> {
  const name = overrides.name ?? `Residencial ${ctx.faker.location.street()}`;
  const out = await run(ctx, 'project.upsert', {
    name,
    developer_name: ctx.faker.company.name(),
    description: ctx.faker.lorem.sentences(2),
    ...(overrides.ref_source === undefined ? {} : { ref_source: overrides.ref_source }),
    ...(overrides.ref_id === undefined ? {} : { ref_id: overrides.ref_id }),
    ...(overrides.metadata === undefined ? {} : { metadata: overrides.metadata }),
  });
  return { projectId: out.project_id, name };
}

export type PropertyHandle = { propertyId: string; name: string; price: number; projectId: string | null };

export async function createProperty(
  ctx: SeedContext,
  overrides: {
    name?: string;
    projectId?: string;
    price?: number;
    ref_source?: string;
    ref_id?: string;
    metadata?: Record<string, unknown>;
  } = {},
): Promise<PropertyHandle> {
  const { faker } = ctx;
  const name = overrides.name ?? `Casa ${faker.location.street()}`;
  const price = overrides.price ?? faker.number.int({ min: 800, max: 9000 }) * 1000;
  const out = await run(ctx, 'property.upsert', {
    ...(overrides.ref_source === undefined ? {} : { ref_source: overrides.ref_source }),
    ...(overrides.ref_id === undefined ? {} : { ref_id: overrides.ref_id }),
    ...(overrides.metadata === undefined ? {} : { metadata: overrides.metadata }),
    kind: 'house',
    subtype: 'detached',
    name,
    description: faker.lorem.sentences(2),
    active: true,
    project_id: overrides.projectId ?? null,
    location: {
      address: faker.location.streetAddress(),
      latitude: faker.location.latitude({ min: 19.2, max: 19.6 }),
      longitude: faker.location.longitude({ min: -99.3, max: -99.0 }),
    },
    financials: {
      operations: [{ type: 'sale', price, currency: COUNTRY[ctx.country].currency }],
    },
    specs: [
      { key: 'bedrooms', scope: 'unit', value: faker.number.int({ min: 1, max: 5 }) },
      { key: 'bathrooms', scope: 'unit', value: faker.number.int({ min: 1, max: 4 }) },
      { key: 'built_area', scope: 'unit', value: faker.number.int({ min: 60, max: 400 }) },
    ],
  });
  return { propertyId: out.property_id, name, price, projectId: overrides.projectId ?? null };
}

export type LeadHandle = { leadId: string; name: string; phone: string; email: string };

export async function createLead(
  ctx: SeedContext,
  overrides: {
    name?: string;
    ref_source?: string;
    ref_id?: string;
    metadata?: Record<string, unknown>;
  } = {},
): Promise<LeadHandle> {
  const { faker } = ctx;
  const first = faker.person.firstName();
  const last = faker.person.lastName();
  const name = overrides.name ?? `${first} ${last}`;
  const phone = faker.helpers.arrayElement(COUNTRY[ctx.country].mobile)
    + faker.string.numeric({ length: 8, allowLeadingZeros: false });
  const email = faker.internet.email({ firstName: first, lastName: last, provider: 'ejemplo.test' }).toLowerCase();
  const out = await run(ctx, 'lead.ingest', {
    name,
    contacts: [{ kind: 'phone', value: phone }, { kind: 'email', value: email }],
    source: 'manual',
    ...(overrides.ref_source === undefined ? {} : { ref_source: overrides.ref_source }),
    ...(overrides.ref_id === undefined ? {} : { ref_id: overrides.ref_id }),
    ...(overrides.metadata === undefined ? {} : { metadata: overrides.metadata }),
  });
  return { leadId: out.lead_id, name, phone, email };
}

export type ConversationHandle = { leadId: string; conversationId: string; messageIds: string[] };

/** One inbound message from the lead; with `reply`, an answer from the agent (new leads become contacted). */
export async function createConversation(
  ctx: SeedContext,
  lead: LeadHandle,
  options: { reply?: boolean; ref_source?: string; ref_id?: string } = {},
): Promise<ConversationHandle> {
  const { faker } = ctx;
  const received = await run(ctx, 'message.receive', {
    lead_id: lead.leadId,
    body: `Hola, soy ${lead.name}. ${faker.helpers.arrayElement([
      '¿Sigue disponible la propiedad?',
      '¿Me puede compartir el precio final?',
      'Quisiera agendar una visita.',
    ])}`,
    ...(options.ref_source === undefined ? {} : { ref_source: options.ref_source }),
    ...(options.ref_id === undefined ? {} : { ref_id: options.ref_id }),
  });
  const messageIds = [received.message_id as string];
  if (options.reply) {
    const reply = await run(ctx, 'message.reply', {
      lead_id: lead.leadId,
      body: `Hola ${lead.name.split(' ')[0]}, con gusto te ayudo. ${faker.lorem.sentence()}`,
    });
    await run(ctx, 'message.delivery', { message_id: reply.message_id, status: 'sent' });
    messageIds.push(reply.message_id);
  }
  return { leadId: lead.leadId, conversationId: received.conversation_id, messageIds };
}

/** Opens the agent's whole week, then books the lead three days out (appointment stage). */
export async function bookAppointment(
  ctx: SeedContext,
  lead: LeadHandle,
  daysAhead = 3,
  overrides: {
    ref_source?: string;
    ref_id?: string;
    metadata?: Record<string, unknown>;
  } = {},
): Promise<{ activityId: string; startsAt: string }> {
  await run(ctx, 'availability.set', {
    user_id: ctx.userId,
    timezone: ctx.timezone,
    slots: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_minute: 0, end_minute: 1440 })),
  });
  const start = new Date(Date.now() + daysAhead * 24 * 3_600_000);
  start.setUTCMinutes(0, 0, 0);
  const out = await run(ctx, 'appointment.book', {
    lead_id: lead.leadId,
    user_id: ctx.userId,
    starts_at: start.toISOString(),
    ...(overrides.ref_source === undefined ? {} : { ref_source: overrides.ref_source }),
    ...(overrides.ref_id === undefined ? {} : { ref_id: overrides.ref_id }),
    ...(overrides.metadata === undefined ? {} : { metadata: overrides.metadata }),
  });
  return { activityId: out.activity_id, startsAt: out.starts_at };
}

export type KnowledgeNoteHandle = { noteId: string; title: string; body: string };

export async function createKnowledgeNote(
  ctx: SeedContext,
  overrides: { title?: string; body?: string } = {},
): Promise<KnowledgeNoteHandle> {
  const title = overrides.title ?? ctx.faker.lorem.sentence(4);
  const body = overrides.body ?? ctx.faker.lorem.sentences(2);
  const out = await run(ctx, 'knowledge.upsert', { title, body });
  return { noteId: out.note_id, title, body };
}

export type McpServerHandle = { mcpServerId: string; name: string; url: string };

export async function createMcpServer(
  ctx: SeedContext,
  overrides: { name?: string; url?: string; key?: string; tools?: string[] } = {},
): Promise<McpServerHandle> {
  const name = overrides.name ?? 'inventario';
  const url = overrides.url ?? 'https://mcp.inmobiliaria-ejemplo.mx/mcp';
  const out = await run(ctx, 'mcp_server.create', {
    name,
    url,
    ...(overrides.key === undefined ? {} : { key: overrides.key }),
    ...(overrides.tools === undefined ? {} : { tools: overrides.tools }),
  });
  return { mcpServerId: out.mcp_server_id, name, url };
}

export async function trashLead(ctx: SeedContext, lead: LeadHandle): Promise<void> {
  await run(ctx, 'lead.trash', { lead_id: lead.leadId, reason: ctx.faker.lorem.sentence() });
}
