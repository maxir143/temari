import { en, es, es_MX, Faker } from '@faker-js/faker';
import { Email, PLAYBOOK_TEMPLATES } from '@temari/contracts';
import type { Db } from '../db/client.ts';
import type { SecretKey } from '../secrets.ts';
import {
  bookAppointment,
  createAccount,
  createAssistantConfig,
  createConversation,
  createKnowledgeNote,
  createLead,
  createProject,
  createProperty,
  setChatModel,
  setFirstContact,
  trashLead,
  type AccountHandle,
  type Country,
  type ConversationHandle,
  type KnowledgeNoteHandle,
  type LeadHandle,
  type ProjectHandle,
  type PropertyHandle,
  type SeedContext,
  type SeedModel,
} from './factories.ts';

export type SeedHandle = {
  scenario: string;
  seed: number;
  account: AccountHandle;
  projects: ProjectHandle[];
  properties: PropertyHandle[];
  /** Leads by stage, so a test can pick one without re-querying. */
  leads: { new: LeadHandle[]; contacted: LeadHandle[]; appointment: LeadHandle[]; trash: LeadHandle[] };
  conversations: ConversationHandle[];
  knowledgeNotes: KnowledgeNoteHandle[];
};

type Scenario = {
  seed: number;
  /** Fixed so relative dates in faker output do not drift with the clock. */
  refDate: string;
  locale: 'es_MX' | 'es';
  country: Country;
  timezone: string;
  run: (ctx: SeedContext, account: AccountHandle) => Promise<Omit<SeedHandle, 'scenario' | 'seed' | 'account'>>;
};

const empty = { projects: [], properties: [], conversations: [], knowledgeNotes: [], leads: { new: [], contacted: [], appointment: [], trash: [] } };

/** A broker with inventory, leads in every stage and live conversations. */
const mxBroker: Scenario = {
  seed: 1001,
  refDate: '2026-06-01T12:00:00.000Z',
  locale: 'es_MX',
  country: 'MX',
  timezone: 'America/Mexico_City',
  async run(ctx) {
    await setFirstContact(ctx, 'auto');
    for (const playbook of Object.keys(PLAYBOOK_TEMPLATES) as (keyof typeof PLAYBOOK_TEMPLATES)[]) {
      await createAssistantConfig(ctx, {
        playbook,
        knobs: PLAYBOOK_TEMPLATES[playbook],
        activation: 'add',
      });
    }
    const project = await createProject(ctx);
    const properties: PropertyHandle[] = [];
    for (let i = 0; i < 6; i++) {
      properties.push(await createProperty(ctx, i < 3 ? { projectId: project.projectId } : {}));
    }
    const leads = { new: [] as LeadHandle[], contacted: [] as LeadHandle[], appointment: [] as LeadHandle[], trash: [] as LeadHandle[] };
    for (let i = 0; i < 12; i++) {
      const lead = await createLead(ctx);
      // 6 new, 2 contacted (by conversation below), 2 appointment, 2 trash
      if (i < 6) leads.new.push(lead);
      else if (i < 8) leads.contacted.push(lead);
      else if (i < 10) leads.appointment.push(lead);
      else leads.trash.push(lead);
    }
    const conversations = [
      await createConversation(ctx, leads.contacted[0]!, { reply: true }),
      await createConversation(ctx, leads.contacted[1]!, { reply: true }),
      await createConversation(ctx, leads.new[0]!),
    ];
    for (const [i, lead] of leads.appointment.entries()) await bookAppointment(ctx, lead, 3 + i);
    for (const lead of leads.trash) await trashLead(ctx, lead);
    const knowledgeNotes = [
      await createKnowledgeNote(ctx, {
        title: 'Zona Del Valle',
        body: 'Del Valle es una colonia céntrica al sur de la Ciudad de México, con restaurantes, escuelas y transporte por Insurgentes y el Metro. Ideal para familias que trabajan en Reforma, Polanco o Santa Fe.',
      }),
      await createKnowledgeNote(ctx, {
        title: 'Proceso de apartado y compra',
        body: 'Para apartar una propiedad se firma una solicitud de compra y se entregan $50,000 MXN de apartado, reembolsables a la firma de la escritura. El resto se cubre con crédito hipotecario o recursos propios en un plazo de 30 a 45 días.',
      }),
      await createKnowledgeNote(ctx, {
        title: 'Créditos Infonavit, Fovissste y bancario',
        body: 'Aceptamos crédito Infonavit, Fovissste y bancario. Enviamos el expediente al instituto y acompañamos al comprador durante la valuación, el otorgamiento y la firma ante notario.',
      }),
      await createKnowledgeNote(ctx, {
        title: 'Cuota de mantenimiento',
        body: 'La cuota de mantenimiento es de $2,500 MXN al mes e incluye vigilancia, limpieza de áreas comunes, elevadores y mantenimiento de alberca y gimnasio.',
      }),
    ];
    return { projects: [project], properties, leads, conversations, knowledgeNotes };
  },
};

/** A fresh Spanish account with nothing in it: onboarding and empty states. */
const esEmpty: Scenario = {
  seed: 2002,
  refDate: '2026-06-01T12:00:00.000Z',
  locale: 'es',
  country: 'ES',
  timezone: 'Europe/Madrid',
  run: async () => empty,
};

export const scenarios = { 'mx-broker': mxBroker, 'es-empty': esEmpty } as const;
export type ScenarioName = keyof typeof scenarios;

/** Seed account email for e2e and dev: the seed prints this account's email and API key. */
export const scenarioEmail = (name: string) => `seed-${name}@ejemplo.test`;

export type SeedOptions = {
  seed?: number;
  email?: string;
  model?: SeedModel;
  secretsKey?: SecretKey;
};

export async function seedScenario(db: Db, name: string, options: SeedOptions = {}): Promise<SeedHandle> {
  if (!Object.hasOwn(scenarios, name)) throw new Error(`unknown scenario: ${name}`);
  const scenario = scenarios[name as ScenarioName] as Scenario;
  const seed = options.seed ?? scenario.seed;
  const email = Email.parse(options.email ?? scenarioEmail(name));
  const faker = new Faker({ locale: [scenario.locale === 'es_MX' ? es_MX : es, es, en] });
  faker.seed(seed);
  faker.setDefaultRefDate(scenario.refDate);
  const account = await createAccount(db, faker, {
    email,
    country: scenario.country,
    timezone: scenario.timezone,
  });
  const ctx: SeedContext = {
    db,
    faker,
    country: scenario.country,
    accountId: account.accountId,
    timezone: scenario.timezone,
  };
  const result = await scenario.run(ctx, account);
  if (options.model) {
    if (!options.secretsKey) throw new Error('secretsKey is required when model is set');
    await setChatModel(ctx, options.model, options.secretsKey);
  }
  return { scenario: name, seed, account, ...result };
}
