import {
  Scope, type AssistantKnobs, type KnowledgeTopic, type LeadLogCategory, type MediaLink, type MessageChannel,
  type PlaybookName, type SecretProvider,
} from '@temari/contracts';
import type { CommandName } from '@temari/contracts';
import type { Faker } from '@faker-js/faker';
import type { Db } from '../db/client.ts';
import { createSecretSetHandler } from '../commands/secret-set.ts';
import { modelSlotSetHandler } from '../commands/model-slot-set.ts';
import { executeCommand, type CommandContext } from '../pipeline.ts';
import type { SecretKey } from '../secrets.ts';

export type Country = 'MX' | 'ES';

/** What every factory needs. `accountId` exists once `createAccount` has run. */
export type SeedContext = {
  db: Db;
  faker: Faker;
  country: Country;
  accountId: string;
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
    actor: { type: 'api_key', id: 'seed' },
    correlationId: 'seed',
    scopes: [...SCOPES],
  };
}

function run(ctx: SeedContext, name: CommandName, input: unknown): Promise<any> {
  return executeCommand(ctx.db, name, input, commandContext(ctx));
}

/** Spreads the defined provenance/metadata overrides into a command payload. */
function refOverrides(o: { ref_source?: string; ref_id?: string; metadata?: Record<string, unknown> }) {
  return {
    ...(o.ref_source === undefined ? {} : { ref_source: o.ref_source }),
    ...(o.ref_id === undefined ? {} : { ref_id: o.ref_id }),
    ...(o.metadata === undefined ? {} : { metadata: o.metadata }),
  };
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

export type AccountHandle = { accountId: string; apiKey: string; name: string; email: string; country: Country; timezone: string };

/** Creates the account through the operator command and returns its owner key once. */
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
  const operator = {
    accountId: null,
    actor: { type: 'operator', id: 'seed' },
    correlationId: 'seed',
  } as const;
  const name = faker.company.name();
  const created = await executeCommand(db, 'account.create', {
    email: input.email,
    name,
    country: input.country,
    timezone: input.timezone,
    ...refOverrides(input),
  }, operator) as { account_id: string; api_key: string };
  return { accountId: created.account_id, apiKey: created.api_key, name, ...input };
}

/** Creates one assistant config version in a playbook through the command, like the panel does. */
export type AssistantConfigHandle = { configId: string; version: number; playbook: PlaybookName };

export async function createAssistantConfig(
  ctx: SeedContext,
  overrides: {
    playbook?: PlaybookName;
    knobs?: AssistantKnobs;
    activation?: 'replace' | 'add';
  } = {},
): Promise<AssistantConfigHandle> {
  const playbook = overrides.playbook ?? 'default';
  const out = await run(ctx, 'assistant_config.create', {
    playbook,
    ...(overrides.knobs === undefined ? {} : { knobs: overrides.knobs }),
    ...(overrides.activation === undefined ? {} : { activation: overrides.activation }),
  });
  return { configId: out.config_id, version: out.version, playbook };
}

/** Sets the account's first-contact policy through the command, like the panel does. */
export async function setFirstContact(ctx: SeedContext, setting: 'auto' | 'off' = 'auto'): Promise<void> {
  await run(ctx, 'account.first_contact_set', { setting });
}

/** Sets what a human reply does to an active assistant through the command, like the panel does. */
export async function setHumanReply(
  ctx: SeedContext,
  setting: 'stop_assistant' | 'require_stop' = 'require_stop',
): Promise<void> {
  await run(ctx, 'account.human_reply_set', { setting });
}

export type WeeklySlot = { weekday: number; start_minute: number; end_minute: number };

/** Sets the account's default weekly hours through the command, like the panel does. */
export async function setAvailability(ctx: SeedContext, timezone: string, slots: WeeklySlot[]): Promise<void> {
  await run(ctx, 'availability.set', { timezone, slots });
}

export type CalendarHandle = { calendarId: string; name: string };

/** Creates a named calendar with its own hours and visit capacity through the command. */
export async function createCalendar(
  ctx: SeedContext,
  input: { name: string; timezone: string; visitCapacity?: number; slots: WeeklySlot[] },
): Promise<CalendarHandle> {
  const out = await run(ctx, 'calendar.set', {
    name: input.name,
    timezone: input.timezone,
    ...(input.visitCapacity === undefined ? {} : { visit_capacity: input.visitCapacity }),
    slots: input.slots,
  });
  return { calendarId: out.calendar_id, name: input.name };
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
    ...refOverrides(overrides),
  });
  return { projectId: out.project_id, name };
}

export type ZoneHandle = { zoneId: string; name: string };

export async function createZone(
  ctx: SeedContext,
  overrides: {
    name?: string;
    aliases?: string[];
    members?: Array<{ state?: string; city?: string; neighborhood?: string }>;
    ref_source?: string;
    ref_id?: string;
    metadata?: Record<string, unknown>;
  } = {},
): Promise<ZoneHandle> {
  const name = overrides.name ?? `Zona ${ctx.faker.location.city()}`;
  const out = await run(ctx, 'zone.upsert', {
    name,
    ...(overrides.aliases === undefined ? {} : { aliases: overrides.aliases }),
    members: overrides.members ?? [{ city: ctx.faker.location.city() }],
    ...refOverrides(overrides),
  });
  return { zoneId: out.zone_id, name };
}

export type PropertyHandle = {
  propertyId: string; name: string; price: number; projectId: string | null; neighborhood: string;
};

export async function createProperty(
  ctx: SeedContext,
  overrides: {
    name?: string;
    projectId?: string;
    price?: number;
    media?: MediaLink[];
    kind?: 'house' | 'building' | 'unit';
    subtype?: string | null;
    parentId?: string;
    tags?: string[];
    /** Replaces the default place and coordinates; the currency follows it. */
    location?: Record<string, unknown>;
    currency?: string;
    ref_source?: string;
    ref_id?: string;
    metadata?: Record<string, unknown>;
  } = {},
): Promise<PropertyHandle> {
  const { faker } = ctx;
  const name = overrides.name ?? `Casa ${faker.location.street()}`;
  const price = overrides.price ?? faker.number.int({ min: 800, max: 9000 }) * 1000;
  const neighborhood = faker.helpers.arrayElement([
    'Roma Norte', 'La Condesa', 'Polanco', 'Del Valle', 'Coyoacán',
    'Juárez', 'Santa Fe', 'Nápoles', 'Escandón', 'San Ángel',
  ]);
  const kind = overrides.kind ?? 'house';
  const out = await run(ctx, 'property.upsert', {
    ...refOverrides(overrides),
    kind,
    subtype: overrides.subtype === undefined ? (kind === 'house' ? 'detached' : null) : overrides.subtype,
    name,
    description: faker.lorem.sentences(2),
    ...(overrides.media === undefined ? {} : { media: overrides.media }),
    ...(overrides.parentId === undefined ? {} : { parent_id: overrides.parentId }),
    ...(overrides.tags === undefined ? {} : { tags: overrides.tags }),
    active: true,
    project_id: overrides.projectId ?? null,
    location: overrides.location ?? {
      state: 'Ciudad de México',
      city: 'Ciudad de México',
      neighborhood,
      address: faker.location.streetAddress(),
      latitude: faker.location.latitude({ min: 19.2, max: 19.6 }),
      longitude: faker.location.longitude({ min: -99.3, max: -99.0 }),
    },
    financials: {
      operations: [{ type: 'sale', price, currency: overrides.currency ?? COUNTRY[ctx.country].currency }],
    },
    specs: [
      { key: 'bedrooms', scope: 'unit', value: faker.number.int({ min: 1, max: 5 }) },
      { key: 'bathrooms', scope: 'unit', value: faker.number.int({ min: 1, max: 4 }) },
      { key: 'built_area', scope: 'unit', value: faker.number.int({ min: 60, max: 400 }) },
    ],
  });
  return {
    propertyId: out.property_id,
    name,
    price,
    projectId: overrides.projectId ?? null,
    neighborhood: (overrides.location?.neighborhood as string | undefined) ?? neighborhood,
  };
}

export type LeadHandle = { leadId: string; name: string; phone: string; email: string };

export async function createLead(
  ctx: SeedContext,
  overrides: {
    name?: string;
    playbook?: string;
    language?: 'es' | 'en';
    scope?: { tags?: string[]; property?: { property_id: string } };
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
    ...(overrides.playbook === undefined ? {} : { playbook: overrides.playbook }),
    ...(overrides.language === undefined ? {} : { language: overrides.language }),
    ...(overrides.scope === undefined ? {} : { scope: overrides.scope }),
    ...refOverrides(overrides),
  });
  return { leadId: out.lead_id, name, phone, email };
}

export type LeadInterestHandle = {
  leadId: string;
  propertyId: string;
  kind: 'interested' | 'offered';
};

/** Links a property to a lead as interested or offered through the command. */
export async function saveLeadInterest(
  ctx: SeedContext,
  lead: LeadHandle,
  property: PropertyHandle,
  kind: 'interested' | 'offered' = 'interested',
): Promise<LeadInterestHandle> {
  await run(ctx, 'lead.interest_save', {
    lead_id: lead.leadId,
    property_id: property.propertyId,
    kind,
  });
  return { leadId: lead.leadId, propertyId: property.propertyId, kind };
}

export type LeadQuestionHandle = { questionId: string; leadId: string };

/** Open question on an inbound message of the lead, through the command. */
export async function askLeadQuestion(
  ctx: SeedContext,
  lead: LeadHandle,
  options: { messageId: string; property: PropertyHandle | null; missing: string },
): Promise<LeadQuestionHandle> {
  const out = await run(ctx, 'lead.question_save', {
    lead_id: lead.leadId,
    message_id: options.messageId,
    property_id: options.property?.propertyId ?? null,
    missing: options.missing,
  });
  return { questionId: out.question_id as string, leadId: lead.leadId };
}

export type LeadLogHandle = {
  logId: string;
  leadId: string;
  category: LeadLogCategory;
  occurredAt: string;
  propertyIds: string[];
  summary: string;
};

/** One lead log entry through the command: stored context only, no event or lead change. */
export async function logLeadEntry(
  ctx: SeedContext,
  lead: LeadHandle,
  overrides: {
    category?: LeadLogCategory;
    occurredAt?: string;
    propertyIds?: string[];
    summary?: string;
    metadata?: Record<string, unknown>;
    ref_source?: string;
    ref_id?: string;
  } = {},
): Promise<LeadLogHandle> {
  const category = overrides.category ?? 'home_viewed';
  const occurredAt = overrides.occurredAt ?? ctx.faker.date.recent({ days: 7 }).toISOString();
  const propertyIds = overrides.propertyIds ?? [];
  const summary = overrides.summary ?? ctx.faker.lorem.sentence();
  const out = await run(ctx, 'lead.log', {
    lead_id: lead.leadId,
    category,
    occurred_at: occurredAt,
    ...(propertyIds.length === 0 ? {} : { property_ids: propertyIds }),
    summary,
    ...refOverrides(overrides),
  });
  return { logId: out.log_id, leadId: lead.leadId, category, occurredAt, propertyIds, summary };
}

export type ConversationHandle = { leadId: string; conversationId: string; messageIds: string[] };

/** One inbound message from the lead; with `reply`, an answer from the agent (new leads become contacted). */
export async function createConversation(
  ctx: SeedContext,
  lead: LeadHandle,
  options: {
    reply?: boolean;
    attachments?: MediaLink[];
    ref_source?: string;
    ref_id?: string;
  } = {},
): Promise<ConversationHandle> {
  const { faker } = ctx;
  const received = await run(ctx, 'message.receive', {
    lead_id: lead.leadId,
    body: `Hola, soy ${lead.name}. ${faker.helpers.arrayElement([
      '¿Sigue disponible la propiedad?',
      '¿Me puede compartir el precio final?',
      'Quisiera agendar una visita.',
    ])}`,
    ...(options.attachments === undefined ? {} : { attachments: options.attachments }),
    ...refOverrides(options),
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

export type LoggedMessageHandle = {
  messageId: string;
  conversationId: string;
  body: string;
  direction: 'inbound' | 'outbound';
  channel: MessageChannel;
  occurredAt: string;
};

/** One past message the broker sent or received by hand: context only, no reply or event. */
export async function logMessage(
  ctx: SeedContext,
  lead: LeadHandle,
  overrides: {
    direction?: 'inbound' | 'outbound';
    channel?: MessageChannel;
    body?: string;
    occurredAt?: string;
    subject?: string;
    attachments?: MediaLink[];
    ref_source?: string;
    ref_id?: string;
  } = {},
): Promise<LoggedMessageHandle> {
  const direction = overrides.direction ?? 'outbound';
  const channel = overrides.channel ?? 'email';
  const body = overrides.body
    ?? `Hola ${lead.name.split(' ')[0]}, ${ctx.faker.lorem.sentence()}`;
  const occurredAt = overrides.occurredAt ?? ctx.faker.date.recent({ days: 7 }).toISOString();
  const subject = overrides.subject
    ?? (channel === 'email' ? ctx.faker.lorem.words(4) : undefined);
  const out = await run(ctx, 'message.log', {
    lead_id: lead.leadId,
    direction,
    channel,
    body,
    occurred_at: occurredAt,
    ...(subject === undefined ? {} : { subject }),
    ...(overrides.attachments === undefined ? {} : { attachments: overrides.attachments }),
    ...refOverrides(overrides),
  });
  return {
    messageId: out.message_id, conversationId: out.conversation_id,
    body, direction, channel, occurredAt,
  };
}

export type LoggedCallHandle = {
  activityId: string;
  startedAt: string;
  durationSeconds: number | null;
  direction: 'inbound' | 'outbound';
  performedBy: string | null;
  note: string | null;
};

/** One past call the broker already had with a lead: context only, no event or stage move. */
export async function logCall(
  ctx: SeedContext,
  lead: LeadHandle,
  overrides: {
    startedAt?: string;
    durationSeconds?: number | null;
    direction?: 'inbound' | 'outbound';
    performedBy?: string | null;
    note?: string | null;
    ref_source?: string;
    ref_id?: string;
    metadata?: Record<string, unknown>;
  } = {},
): Promise<LoggedCallHandle> {
  const direction = overrides.direction ?? 'outbound';
  const startedAt = overrides.startedAt ?? ctx.faker.date.recent({ days: 3 }).toISOString();
  const durationSeconds = overrides.durationSeconds === undefined
    ? ctx.faker.number.int({ min: 60, max: 1200 })
    : overrides.durationSeconds;
  const performedBy = overrides.performedBy === undefined
    ? ctx.faker.person.fullName()
    : overrides.performedBy;
  const note = overrides.note === undefined ? ctx.faker.lorem.sentence() : overrides.note;
  const out = await run(ctx, 'call.log', {
    lead_id: lead.leadId,
    started_at: startedAt,
    direction,
    ...(durationSeconds === null ? {} : { duration_seconds: durationSeconds }),
    ...(performedBy === null ? {} : { performed_by: performedBy }),
    ...(note === null ? {} : { note }),
    ...refOverrides(overrides),
  });
  return {
    activityId: out.activity_id,
    startedAt,
    durationSeconds,
    direction,
    performedBy,
    note,
  };
}

/** Opens the agent's whole week, then books the lead three days out (appointment stage). */
export async function bookAppointment(
  ctx: SeedContext,
  lead: LeadHandle,
  daysAhead = 3,
  overrides: {
    property_id?: string | null;
    ref_source?: string;
    ref_id?: string;
    metadata?: Record<string, unknown>;
  } = {},
): Promise<{ activityId: string; startsAt: string }> {
  await run(ctx, 'availability.set', {
    timezone: ctx.timezone,
    slots: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_minute: 0, end_minute: 1440 })),
  });
  const start = new Date(Date.now() + daysAhead * 24 * 3_600_000);
  start.setUTCMinutes(0, 0, 0);
  const out = await run(ctx, 'appointment.book', {
    lead_id: lead.leadId,
    starts_at: start.toISOString(),
    ...(overrides.property_id === undefined ? {} : { property_id: overrides.property_id }),
    ...refOverrides(overrides),
  });
  return { activityId: out.activity_id, startsAt: out.starts_at };
}

/** Blocks account-level busy time with no lead, after the seeded lead visits by default. */
export async function bookBusyTime(
  ctx: SeedContext,
  daysAhead = 5,
  overrides: {
    property_id?: string | null;
    note?: string;
    ref_source?: string;
    ref_id?: string;
    metadata?: Record<string, unknown>;
  } = {},
): Promise<{ activityId: string; startsAt: string }> {
  const start = new Date(Date.now() + daysAhead * 24 * 3_600_000);
  start.setUTCMinutes(0, 0, 0);
  const out = await run(ctx, 'appointment.book', {
    starts_at: start.toISOString(),
    force: true,
    ...(overrides.property_id === undefined ? {} : { property_id: overrides.property_id }),
    ...(overrides.note === undefined ? {} : { note: overrides.note }),
    ...refOverrides(overrides),
  });
  return { activityId: out.activity_id, startsAt: out.starts_at };
}

export type KnowledgeNoteHandle = {
  noteId: string;
  title: string;
  body: string;
  topic: KnowledgeTopic;
};

export async function createKnowledgeNote(
  ctx: SeedContext,
  overrides: { title?: string; body?: string; topic?: KnowledgeTopic } = {},
): Promise<KnowledgeNoteHandle> {
  const title = overrides.title ?? ctx.faker.lorem.sentence(4);
  const body = overrides.body ?? ctx.faker.lorem.sentences(2);
  const topic = overrides.topic ?? 'general';
  const out = await run(ctx, 'knowledge.upsert', {
    title,
    body,
    ...(overrides.topic === undefined ? {} : { topic: overrides.topic }),
  });
  return { noteId: out.note_id, title, body, topic };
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
