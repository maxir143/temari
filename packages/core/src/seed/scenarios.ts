import { en, es, es_MX, Faker } from '@faker-js/faker';
import type { Db } from '../db/client.ts';
import {
  bookAppointment,
  createAccount,
  createConversation,
  createLead,
  createProject,
  createProperty,
  trashLead,
  type AccountHandle,
  type Country,
  type ConversationHandle,
  type LeadHandle,
  type ProjectHandle,
  type PropertyHandle,
  type SeedContext,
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

const empty = { projects: [], properties: [], conversations: [], leads: { new: [], contacted: [], appointment: [], trash: [] } };

/** A broker with inventory, leads in every stage and live conversations. */
const mxBroker: Scenario = {
  seed: 1001,
  refDate: '2026-06-01T12:00:00.000Z',
  locale: 'es_MX',
  country: 'MX',
  timezone: 'America/Mexico_City',
  async run(ctx) {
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
    return { projects: [project], properties, leads, conversations };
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

/** Login for e2e and dev: request an OTP for this email; the code prints in the worker output. */
export const scenarioEmail = (name: string) => `seed-${name}@ejemplo.test`;

export async function seedScenario(db: Db, name: string, options: { seed?: number } = {}): Promise<SeedHandle> {
  if (!Object.hasOwn(scenarios, name)) throw new Error(`unknown scenario: ${name}`);
  const scenario = scenarios[name as ScenarioName] as Scenario;
  const seed = options.seed ?? scenario.seed;
  const faker = new Faker({ locale: [scenario.locale === 'es_MX' ? es_MX : es, es, en] });
  faker.seed(seed);
  faker.setDefaultRefDate(scenario.refDate);
  const account = await createAccount(db, faker, {
    email: scenarioEmail(name),
    country: scenario.country,
    timezone: scenario.timezone,
  });
  const ctx: SeedContext = {
    db,
    faker,
    country: scenario.country,
    accountId: account.accountId,
    userId: account.userId,
    timezone: scenario.timezone,
  };
  return { scenario: name, seed, account, ...(await scenario.run(ctx, account)) };
}
