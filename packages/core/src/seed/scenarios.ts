import { en, es, es_MX, Faker } from '@faker-js/faker';
import { Email, PLAYBOOK_TEMPLATES, type MediaLink } from '@temari/contracts';
import type { Db } from '../db/client.ts';
import type { SecretKey } from '../secrets.ts';
import {
  bookAppointment,
  bookBusyTime,
  createAccount,
  createAssistantConfig,
  createCalendar,
  createConversation,
  createKnowledgeNote,
  createLead,
  createProject,
  createProperty,
  createZone,
  logCall,
  logLeadEntry,
  logMessage,
  askLeadQuestion,
  saveLeadInterest,
  setAvailability,
  setChatModel,
  setFirstContact,
  trashLead,
  type AccountHandle,
  type Country,
  type ConversationHandle,
  type KnowledgeNoteHandle,
  type LeadHandle,
  type LeadInterestHandle,
  type LeadLogHandle,
  type ProjectHandle,
  type PropertyHandle,
  type ZoneHandle,
  type SeedContext,
  type SeedModel,
} from './factories.ts';

export type SeedHandle = {
  scenario: string;
  seed: number;
  account: AccountHandle;
  projects: ProjectHandle[];
  properties: PropertyHandle[];
  zones: ZoneHandle[];
  /** Leads by stage, so a test can pick one without re-querying. */
  leads: { new: LeadHandle[]; contacted: LeadHandle[]; appointment: LeadHandle[]; trash: LeadHandle[] };
  interests: LeadInterestHandle[];
  leadLogs: LeadLogHandle[];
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

const empty = { projects: [], properties: [], zones: [], conversations: [], knowledgeNotes: [], interests: [], leadLogs: [], leads: { new: [], contacted: [], appointment: [], trash: [] } };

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
    const mediaSets: MediaLink[][] = [
      [
        { type: 'image', url: 'https://media.ejemplo.example/departamento-roma/fachada.jpg', text: 'Fachada del edificio en Roma Norte' },
        { type: 'image', url: 'https://media.ejemplo.example/departamento-roma/sala.jpg', text: 'Sala con ventanales al jardín' },
      ],
      [
        { type: 'image', url: 'https://media.ejemplo.example/departamento-condesa/recamara.jpg', text: 'Recámara principal con vestidor' },
        { type: 'video', url: 'https://media.ejemplo.example/departamento-condesa/tour.mp4', text: 'Recorrido en video del departamento' },
        { type: 'web_page', url: 'https://media.ejemplo.example/departamento-condesa/ficha', text: 'Ficha con planos y especificaciones' },
      ],
      [
        { type: 'image', url: 'https://media.ejemplo.example/casa-polanco/jardin.jpg', text: 'Jardín privado de la casa' },
        { type: 'image', url: 'https://media.ejemplo.example/casa-polanco/cocina.jpg', text: 'Cocina integral con isla' },
        { type: 'file', url: 'https://media.ejemplo.example/casa-polanco/brochure.pdf', text: 'Brochure de la propiedad en PDF' },
        { type: 'audio', url: 'https://media.ejemplo.example/casa-polanco/nota.ogg', text: 'Nota de voz del corredor sobre la casa' },
      ],
      [
        { type: 'image', url: 'https://media.ejemplo.example/departamento-del-valle/terraza.jpg', text: 'Terraza con vista a la avenida' },
        { type: 'web_page', url: 'https://media.ejemplo.example/departamento-del-valle/recorrido', text: 'Recorrido virtual del departamento' },
      ],
      [
        { type: 'image', url: 'https://media.ejemplo.example/casa-coyoacan/fachada.jpg', text: 'Fachada de la casa en Coyoacán' },
        { type: 'image', url: 'https://media.ejemplo.example/casa-coyoacan/estudio.jpg', text: 'Estudio con libreros empotrados' },
        { type: 'file', url: 'https://media.ejemplo.example/casa-coyoacan/plano.pdf', text: 'Plano de distribución en PDF' },
      ],
    ];
    const properties: PropertyHandle[] = [];
    for (let i = 0; i < 6; i++) {
      const media = mediaSets[i];
      properties.push(await createProperty(ctx, {
        ...(i < 3 ? { projectId: project.projectId } : {}),
        ...(media === undefined ? {} : { media }),
      }));
    }
    const neighborhoods = [...new Set(properties.map((property) => property.neighborhood))];
    const zones = [
      await createZone(ctx, {
        name: 'Ciudad de México',
        aliases: ['CDMX'],
        members: [{ state: 'Ciudad de México' }],
      }),
      await createZone(ctx, {
        name: 'Zona Metropolitana',
        aliases: ['la metropolitana'],
        members: neighborhoods.map((neighborhood) => ({ neighborhood })),
      }),
    ];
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
    for (const [i, lead] of leads.appointment.entries()) {
      await bookAppointment(ctx, lead, 3 + i, { property_id: properties[i]!.propertyId });
    }
    await bookBusyTime(ctx, 5);
    await logMessage(ctx, leads.contacted[1]!, {
      channel: 'email',
      body: 'Hola, te comparto por correo la ficha del departamento en Del Valle que vimos ayer; cualquier duda me escribes por aquí.',
      subject: 'Ficha del departamento en Del Valle',
    });
    await logCall(ctx, leads.contacted[0]!, {
      durationSeconds: 240,
      note: 'Hablamos del presupuesto y quedamos en agendar una visita.',
    });
    const interests = [
      await saveLeadInterest(ctx, leads.contacted[0]!, properties[0]!, 'interested'),
      await saveLeadInterest(ctx, leads.appointment[0]!, properties[1]!, 'offered'),
    ];
    await askLeadQuestion(ctx, leads.contacted[0]!, {
      messageId: conversations[0]!.messageIds[0]!,
      property: properties[0]!,
      missing: 'Fecha de entrega y si acepta crédito hipotecario',
    });
    const leadLogs = [
      await logLeadEntry(ctx, leads.contacted[0]!, {
        category: 'home_viewed',
        propertyIds: [properties[0]!.propertyId],
        summary: 'Vio la ficha del departamento en Roma Norte en el portal.',
      }),
      await logLeadEntry(ctx, leads.contacted[0]!, {
        category: 'search',
        summary: 'Buscó departamentos de dos recámaras en Del Valle.',
      }),
      await logLeadEntry(ctx, leads.contacted[0]!, {
        category: 'email_clicked',
        summary: 'Hizo clic en la ficha del departamento que le enviamos por correo.',
      }),
    ];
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
      await createKnowledgeNote(ctx, {
        title: 'Queja por retraso en la entrega',
        topic: 'complaint',
        body: 'Si la entrega de tu departamento se retrasa, escríbenos por este medio con tu número de contrato. Revisamos el avance de obra con la desarrolladora y te respondemos en un máximo de 48 horas con una fecha actualizada o las opciones de compensación que marque tu contrato.',
      }),
      await createKnowledgeNote(ctx, {
        title: 'Contrato de compraventa y derechos del comprador',
        topic: 'legal',
        body: 'La compraventa se formaliza ante notario con el contrato firmado y el certificado de libertad de gravamen. El comprador tiene derecho a revisar el contrato antes de firmar, a recibir el reglamento de copropiedad y, en caso de incumplimiento, a solicitar la devolución de su apartado conforme a las cláusulas pactadas.',
      }),
    ];
    return { projects: [project], properties, zones, leads, interests, leadLogs, conversations, knowledgeNotes };
  },
};

/**
 * One Mexican account with four agents: Mexican homes in Spanish, Spanish homes in English on
 * their own calendar with online visits, one building with units, and fractional homes only.
 * Each agent has one lead, with that lead's scope and language.
 */
const mxMultiAgent: Scenario = {
  seed: 3003,
  refDate: '2026-06-01T12:00:00.000Z',
  locale: 'es_MX',
  country: 'MX',
  timezone: 'America/Mexico_City',
  async run(ctx) {
    const weekdays = [1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_minute: 540, end_minute: 1080 }));
    await setAvailability(ctx, 'America/Mexico_City', weekdays);
    await createCalendar(ctx, {
      name: 'madrid',
      timezone: 'Europe/Madrid',
      slots: [1, 2, 3, 4, 5].flatMap((weekday) => [
        { weekday, start_minute: 600, end_minute: 840 },
        { weekday, start_minute: 960, end_minute: 1140 },
      ]),
    });

    await createAssistantConfig(ctx, {
      playbook: 'mx_sales',
      knobs: { ...PLAYBOOK_TEMPLATES.property_visit, language: 'es', inventory_tags: ['mexico'] },
      activation: 'add',
    });
    await createAssistantConfig(ctx, {
      playbook: 'es_online',
      knobs: {
        ...PLAYBOOK_TEMPLATES.property_visit,
        language: 'en',
        country: 'ES',
        calendar: 'madrid',
        meeting_modes: ['online'],
        inventory_tags: ['espana'],
      },
      activation: 'add',
    });
    await createAssistantConfig(ctx, {
      playbook: 'building',
      knobs: { ...PLAYBOOK_TEMPLATES.property_visit, language: 'es', inventory_tags: ['mexico'] },
      activation: 'add',
    });
    await createAssistantConfig(ctx, {
      playbook: 'fractional',
      knobs: { ...PLAYBOOK_TEMPLATES.property_visit, language: 'es', inventory_tags: ['fractional'] },
      activation: 'add',
    });

    const mexicanHomes = [
      await createProperty(ctx, { tags: ['mexico'] }),
      await createProperty(ctx, { tags: ['mexico'] }),
    ];
    const building = await createProperty(ctx, {
      name: 'Edificio Álamos 45',
      kind: 'building',
      subtype: null,
      tags: ['mexico'],
    });
    const units: PropertyHandle[] = [];
    for (const [i, name] of ['Departamento 101', 'Departamento 102', 'Departamento 201'].entries()) {
      units.push(await createProperty(ctx, {
        name,
        kind: 'unit',
        subtype: 'apartment',
        parentId: building.propertyId,
        price: 3_200_000 + i * 150_000,
      }));
    }
    const fractionalHome = await createProperty(ctx, {
      name: 'Casa Jardines del Pedregal',
      tags: ['fractional'],
      price: 4_800_000,
    });
    const spanishHomes = [
      await createProperty(ctx, {
        name: 'Adosado en Chamberí',
        subtype: 'townhouse',
        tags: ['espana'],
        currency: 'EUR',
        price: 520_000,
        location: {
          state: 'Comunidad de Madrid',
          city: 'Madrid',
          neighborhood: 'Chamberí',
          address: 'Calle de Trafalgar 14',
          latitude: 40.4374,
          longitude: -3.7035,
        },
      }),
      await createProperty(ctx, {
        name: 'Chalet en Salamanca',
        subtype: 'detached',
        tags: ['espana'],
        currency: 'EUR',
        price: 890_000,
        location: {
          state: 'Comunidad de Madrid',
          city: 'Madrid',
          neighborhood: 'Salamanca',
          address: 'Calle de Serrano 60',
          latitude: 40.4262,
          longitude: -3.6843,
        },
      }),
    ];

    const leads = {
      new: [
        await createLead(ctx, { playbook: 'mx_sales', language: 'es' }),
        await createLead(ctx, { playbook: 'es_online', language: 'en' }),
        await createLead(ctx, {
          playbook: 'building',
          language: 'es',
          scope: { property: { property_id: building.propertyId } },
        }),
        await createLead(ctx, {
          playbook: 'fractional',
          language: 'es',
          scope: { tags: ['fractional'] },
        }),
      ],
      contacted: [] as LeadHandle[],
      appointment: [] as LeadHandle[],
      trash: [] as LeadHandle[],
    };
    return {
      projects: [],
      properties: [...mexicanHomes, building, ...units, fractionalHome, ...spanishHomes],
      zones: [],
      leads,
      interests: [],
      leadLogs: [],
      conversations: [],
      knowledgeNotes: [],
    };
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

export const scenarios = { 'mx-broker': mxBroker, 'mx-multi-agent': mxMultiAgent, 'es-empty': esEmpty } as const;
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
