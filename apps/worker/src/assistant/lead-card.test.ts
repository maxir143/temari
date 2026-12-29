import type { AssistantContext, PropertyChange } from '@temari/core';
import { describe, expect, it } from 'vitest';
import { handoffNote, leadCard } from './lead-card.ts';
import { REPLY_PROMPT } from './prompts.ts';

function context(overrides: Partial<AssistantContext> = {}): AssistantContext {
  return {
    timezone: 'America/Mexico_City',
    responseTimezone: 'America/Mexico_City',
    firstContact: 'off',
    lead: {
      id: 'lead-1',
      name: 'Ana',
      agentName: null,
      stage: 'contacted',
      assistantState: 'active',
      qualification: {},
      context: null,
      anchorPropertyId: null,
    },
    contacts: [],
    conversations: [],
    messages: [],
    storedMessageCount: 0,
    memory: [],
    greeted: false,
    startedBy: null,
    calls: [],
    visits: [],
    interests: [],
    pastVisits: [],
    log: [],
    answers: [],
    reactions: [],
    ...overrides,
  };
}

const labels = [
  { key: 'operation.rental', label: 'Renta' },
  { key: 'kind.unit', label: 'Departamento' },
  { key: 'subtype.unit.apartment', label: 'Depto' },
  { key: 'spec.bedrooms', label: 'recámaras' },
  { key: 'spec.bathrooms', label: 'baños completos' },
];

describe('leadCard', () => {
  it('renders all sections in order with one current value each', () => {
    const card = leadCard(context({
      lead: {
        ...context().lead,
        qualification: {
          operation: 'rental',
          kind: 'unit',
          subtype: 'apartment',
          budget_min: 1_000_000,
          budget_max: 2_000_000,
          currency: 'MXN',
          zone: 'Polanco',
          bedrooms_min: 2,
          bathrooms_min: 2,
          timing: 'este año',
        },
      },
      contacts: [
        { kind: 'email', value: 'ana@example.com' },
        { kind: 'phone', value: '+525512345678' },
      ],
      visits: [{
        activityId: 'visit-1',
        startsAt: new Date('2030-01-07T16:00:00.000Z'),
        propertyId: 'home-1',
        propertyName: 'Casa Lirio',
      }],
      pastVisits: [
        {
          startsAt: new Date('2029-12-02T16:00:00.000Z'),
          propertyId: 'home-2',
          propertyName: 'Casa Roble',
          result: 'held',
        },
      ],
      memory: ['n1', 'n2', 'n3', 'n4', 'n5', 'n6'],
    }), {
      locale: 'es-MX',
      timeZone: 'America/Mexico_City',
      labels,
    });

    expect(Object.keys(card)).toEqual(['contacto_guardado', 'busca', 'viviendas', 'visitas', 'notas']);
    expect(card.contacto_guardado).toEqual({
      nombre: 'Ana',
      correo: 'ana@example.com',
      telefono: '+525512345678',
    });
    expect(card.busca).toEqual({
      operacion: 'Renta',
      tipo: 'Depto',
      presupuesto: '1,000,000–2,000,000 MXN',
      zona: 'Polanco',
      recamaras: '2 recámaras',
      banos: '2 baños completos',
      momento: 'este año',
    });
    const fullVisitDate = new Intl.DateTimeFormat('es-MX', {
      dateStyle: 'full',
      timeStyle: 'short',
      timeZone: 'America/Mexico_City',
    }).format(new Date('2030-01-07T16:00:00.000Z'));
    expect(card.visitas?.proximas).toEqual([{
      activity_id: 'visit-1',
      fecha: fullVisitDate,
      vivienda: 'Casa Lirio',
    }]);
    expect(card.visitas?.proximas?.[0]?.fecha).toMatch(/lunes/i);
    expect(card.visitas?.pasadas).toEqual([{
      fecha: expect.any(String),
      vivienda: 'Casa Roble',
      resultado: 'visitada',
    }]);
    expect(card.notas).toEqual(['n2', 'n3', 'n4', 'n5', 'n6']);
  });

  it('dates an en-US card with the past visit naming its month', () => {
    const card = leadCard(context({
      visits: [{
        activityId: 'visit-1',
        startsAt: new Date('2030-01-07T16:00:00.000Z'),
        propertyId: 'home-1',
        propertyName: 'Casa Lirio',
      }],
      pastVisits: [{
        startsAt: new Date('2029-01-02T16:00:00.000Z'),
        propertyId: 'home-2',
        propertyName: 'Casa Roble',
        result: 'held',
      }],
    }), {
      locale: 'en-US',
      timeZone: 'America/Mexico_City',
      labels: [],
    });

    expect(card.visitas?.proximas?.[0]?.fecha).toBe('Monday, January 7, 2030 at 10:00');
    expect(card.visitas?.pasadas?.[0]?.fecha).toBe('Jan 2, 2029, 10:00');
  });

  it('uses the current qualification budget only and keeps other-caller notes under notas', () => {
    const card = leadCard(context({
      lead: {
        ...context().lead,
        qualification: { budget_max: 2_000_000, currency: 'MXN' },
      },
      memory: ['presupuesto máximo: 1,000,000 MXN'],
    }), {
      locale: 'es-MX',
      timeZone: 'America/Mexico_City',
      labels,
    });

    expect(card.busca?.presupuesto).toBe('hasta 2,000,000 MXN');
    expect(card.notas).toEqual(['presupuesto máximo: 1,000,000 MXN']);
  });

  it('gives each home its estado from visits and interests', () => {
    const past = (
      propertyId: string,
      result: 'held' | 'no_show' | 'cancelled',
    ) => ({
      startsAt: new Date('2029-01-01T16:00:00.000Z'),
      propertyId,
      propertyName: `Casa ${propertyId}`,
      result,
    });
    const card = leadCard(context({
      interests: [
        {
          property_id: 'p1', name: 'Casa 1', place: null,
          active: true, interested: true, offered: false,
        },
        {
          property_id: 'p2', name: 'Casa 2', place: null,
          active: true, interested: false, offered: true,
        },
        {
          property_id: 'p3', name: 'Casa 3', place: null,
          active: true, interested: true, offered: true,
        },
      ],
      visits: [{
        activityId: 'v3',
        startsAt: new Date('2030-01-07T16:00:00.000Z'),
        propertyId: 'p3',
        propertyName: 'Casa 3',
      }],
      pastVisits: [
        past('p4', 'held'),
        past('p5', 'no_show'),
        past('p6', 'cancelled'),
      ],
    }), {
      locale: 'es-MX',
      timeZone: 'America/Mexico_City',
      labels,
    });

    expect(card.viviendas?.map((home) => [home.property_id, home.estado])).toEqual([
      ['p1', 'interesado'],
      ['p2', 'ofrecida'],
      ['p3', 'visita_agendada'],
      ['p4', 'visitada'],
      ['p5', 'no_asistio'],
    ]);
    expect(card.viviendas?.some((home) => home.estado === 'visita_cancelada')).toBe(false);
    const cancelled = leadCard(context({
      pastVisits: [past('p6', 'cancelled')],
    }), { locale: 'es-MX', timeZone: 'America/Mexico_City', labels });
    expect(cancelled.viviendas).toEqual([{
      property_id: 'p6',
      nombre: 'Casa p6',
      estado: 'visita_cancelada',
    }]);
  });

  it('computes home estado from time before interests: upcoming, newest past, offered, interested', () => {
    const past = (
      propertyId: string,
      startsAt: string,
      result: 'held' | 'no_show' | 'cancelled',
    ) => ({
      startsAt: new Date(startsAt),
      propertyId,
      propertyName: `Casa ${propertyId}`,
      result,
    });
    const card = leadCard(context({
      interests: [
        {
          property_id: 'rebooked', name: 'Casa rebooked', place: null,
          active: true, interested: true, offered: true,
        },
        {
          property_id: 'later-held', name: 'Casa later-held', place: null,
          active: true, interested: false, offered: true,
        },
        {
          property_id: 'offered', name: 'Casa offered', place: null,
          active: true, interested: true, offered: true,
        },
        {
          property_id: 'interested', name: 'Casa interested', place: null,
          active: true, interested: true, offered: false,
        },
      ],
      visits: [{
        activityId: 'visit-rebooked',
        startsAt: new Date('2031-02-01T16:00:00.000Z'),
        propertyId: 'rebooked',
        propertyName: 'Casa rebooked',
      }],
      pastVisits: [
        past('rebooked', '2030-01-10T16:00:00.000Z', 'cancelled'),
        past('later-held', '2030-03-10T16:00:00.000Z', 'held'),
        past('later-held', '2030-01-10T16:00:00.000Z', 'cancelled'),
      ],
    }), {
      locale: 'es-MX',
      timeZone: 'America/Mexico_City',
      labels,
    });

    expect(card.viviendas?.map((home) => [home.property_id, home.estado])).toEqual([
      ['rebooked', 'visita_agendada'],
      ['later-held', 'visitada'],
      ['offered', 'ofrecida'],
      ['interested', 'interesado'],
    ]);
  });

  it('marks an inactive home ya_no_disponible unless it has an upcoming visit', () => {
    const card = leadCard(context({
      interests: [
        {
          property_id: 'gone', name: 'Casa gone', place: null,
          active: false, interested: true, offered: true,
        },
        {
          property_id: 'still-visiting', name: 'Casa still-visiting', place: null,
          active: false, interested: false, offered: true,
        },
      ],
      visits: [{
        activityId: 'visit-still',
        startsAt: new Date('2031-02-01T16:00:00.000Z'),
        propertyId: 'still-visiting',
        propertyName: 'Casa still-visiting',
      }],
      pastVisits: [{
        startsAt: new Date('2030-01-10T16:00:00.000Z'),
        propertyId: 'gone',
        propertyName: 'Casa gone',
        result: 'held',
      }],
    }), {
      locale: 'es-MX',
      timeZone: 'America/Mexico_City',
      labels,
    });

    expect(card.viviendas?.map((home) => [home.property_id, home.estado])).toEqual([
      ['gone', 'ya_no_disponible'],
      ['still-visiting', 'visita_agendada'],
    ]);
  });

  it('puts bathrooms_min on the card as banos with the account label', () => {
    const card = leadCard(context({
      lead: {
        ...context().lead,
        qualification: { bathrooms_min: 3 },
      },
    }), {
      locale: 'es-MX',
      timeZone: 'America/Mexico_City',
      labels,
    });

    expect(card.busca?.banos).toBe('3 baños completos');
  });

  it('renders only the base card rule for a lead without homes or past visits', () => {
    const base = 'Los datos guardados del lead ya fueron confirmados: no los vuelvas a preguntar.';
    const input = {
      now: new Date('2030-01-07T16:00:00.000Z'),
      accountName: 'Cuadra Norte',
      leadName: 'Ana',
      presentation: 'asistente virtual de Cuadra Norte',
      agentName: null,
      qualification: {},
      locale: 'es-MX' as const,
      timeZone: 'America/Mexico_City',
    };
    const noCard = REPLY_PROMPT.system(input);
    expect(noCard).toContain(base);
    expect(noCard).not.toContain('Nunca ofrezcas una vivienda marcada ya_no_disponible.');
    expect(noCard).not.toContain('Nunca digas que guardas registros ni que viste su actividad.');
    expect(noCard).not.toContain('"falta"');

    const searchOnly = REPLY_PROMPT.system({
      ...input,
      card: leadCard(context({ memory: ['nota'] }), {
        locale: 'es-MX',
        timeZone: 'America/Mexico_City',
        labels,
      }),
    });
    expect(searchOnly).toContain(base);
    expect(searchOnly).not.toContain('Nunca ofrezcas una vivienda marcada ya_no_disponible.');
    expect(searchOnly).not.toContain('Nunca digas que guardas registros ni que viste su actividad.');
  });

  it('adds each extra card sentence only in its case', () => {
    const input = {
      now: new Date('2030-01-07T16:00:00.000Z'),
      accountName: 'Cuadra Norte',
      leadName: 'Ana',
      presentation: 'asistente virtual de Cuadra Norte',
      agentName: null,
      qualification: {},
      locale: 'es-MX' as const,
      timeZone: 'America/Mexico_City',
    };
    const base = 'Los datos guardados del lead ya fueron confirmados: no los vuelvas a preguntar.';
    const unavailableRule = 'Nunca ofrezcas una vivienda marcada ya_no_disponible.';
    const recordsRule = 'Nunca digas que guardas registros ni que viste su actividad.';

    const offeredCard = leadCard(context({
      interests: [{
        property_id: 'p1', name: 'Casa Lirio', place: null,
        active: true, interested: false, offered: true,
      }],
    }), { locale: 'es-MX', timeZone: 'America/Mexico_City', labels });
    const offered = REPLY_PROMPT.system({ ...input, card: offeredCard });
    expect(offered).toContain(base);
    expect(offered).not.toContain(unavailableRule);
    expect(offered).toContain(recordsRule);

    const unavailableCard = leadCard(context({
      interests: [{
        property_id: 'p1', name: 'Casa Lirio', place: null,
        active: false, interested: true, offered: false,
      }],
    }), { locale: 'es-MX', timeZone: 'America/Mexico_City', labels });
    const unavailable = REPLY_PROMPT.system({ ...input, card: unavailableCard });
    expect(unavailable).toContain(base);
    expect(unavailable).toContain(unavailableRule);
    expect(unavailable).toContain(recordsRule);
    expect(unavailable.indexOf(unavailableRule)).toBeGreaterThan(unavailable.indexOf(base));
    expect(unavailable.indexOf(recordsRule)).toBeGreaterThan(unavailable.indexOf(unavailableRule));

    const pastOnlyCard = leadCard(context({
      pastVisits: [{
        startsAt: new Date('2029-12-02T16:00:00.000Z'),
        propertyId: 'p1',
        propertyName: 'Casa Lirio',
        result: 'held',
      }],
    }), { locale: 'es-MX', timeZone: 'America/Mexico_City', labels });
    // A past visit also links its home on the card, so only the unavailable rule stays out.
    const pastOnly = REPLY_PROMPT.system({ ...input, card: pastOnlyCard });
    expect(pastOnly).not.toContain(unavailableRule);
    expect(pastOnly).toContain(recordsRule);

    const pastVisitsWithoutHomes = {
      visitas: { pasadas: [{ fecha: '1/1/30', resultado: 'visitada' as const }] },
    };
    const noHomes = REPLY_PROMPT.system({ ...input, card: pastVisitsWithoutHomes });
    expect(noHomes).toContain(base);
    expect(noHomes).not.toContain(unavailableRule);
    expect(noHomes).toContain(recordsRule);
  });

  it('drops the oldest notes first when the card exceeds 1,500 characters', () => {
    const notes = [1, 2, 3, 4, 5].map((index) => `nota-${index}-${'z'.repeat(420)}`);
    const card = leadCard(context({ memory: notes }), {
      locale: 'es-MX',
      timeZone: 'America/Mexico_City',
      labels,
    });

    expect(JSON.stringify(card).length).toBeLessThanOrEqual(1_500);
    expect(card.notas?.length).toBeGreaterThan(0);
    expect(card.notas!.length).toBeLessThan(5);
    expect(card.notas).toEqual(notes.slice(notes.length - card.notas!.length));
  });

  it('omits empty sections and never puts falta on the card', () => {
    const card = leadCard(context({
      lead: {
        ...context().lead,
        name: null,
        qualification: { zone: 'Condesa' },
      },
      memory: [],
    }), {
      locale: 'es-MX',
      timeZone: 'America/Mexico_City',
      labels,
    });

    expect(card.contacto_guardado).toBeUndefined();
    expect(card.viviendas).toBeUndefined();
    expect(card.visitas).toBeUndefined();
    expect(card.notas).toBeUndefined();
    expect(card.busca).toEqual({ zona: 'Condesa' });
    expect(Object.keys(card)).toEqual(['busca']);
    expect(card).not.toHaveProperty('falta');
  });

  it('drops past visits first, then the oldest homes, to stay under 1,500 characters', () => {
    const longName = (index: number) => `Casa ${index} ${'x'.repeat(220)}`;
    const card = leadCard(context({
      interests: [1, 2, 3, 4, 5].map((index) => ({
        property_id: `home-${index}`,
        name: longName(index),
        place: 'Colonia larga, Ciudad',
        active: true,
        interested: true,
        offered: false,
      })),
      pastVisits: [1, 2, 3].map((index) => ({
        startsAt: new Date('2029-01-01T16:00:00.000Z'),
        propertyId: `home-${index}`,
        propertyName: longName(index),
        result: 'held',
      })),
    }), {
      locale: 'es-MX',
      timeZone: 'America/Mexico_City',
      labels,
    });

    expect(JSON.stringify(card).length).toBeLessThanOrEqual(1_500);
    expect(card.visitas?.pasadas).toBeUndefined();
    const ids = card.viviendas?.map((home) => home.property_id) ?? [];
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.length).toBeLessThan(5);
    expect(ids).toEqual(['home-1', 'home-2', 'home-3', 'home-4', 'home-5'].slice(0, ids.length));
    expect(ids).not.toContain('home-5');
  });

  it('escapes card data in lead_data like the rest of the block', () => {
    const card = leadCard(context({
      lead: {
        ...context().lead,
        name: 'Ana <script>',
        qualification: { zone: 'Roma <b>' },
      },
      interests: [{
        property_id: 'home-1',
        name: 'Casa <Lirio>',
        place: 'Roma',
        active: true,
        interested: true,
        offered: false,
      }],
    }), { locale: 'es-MX', timeZone: 'America/Mexico_City', labels });

    const text = REPLY_PROMPT.leadData({
      now: new Date('2026-06-15T23:30:00Z'),
      accountName: 'Ponce Angulo Hermanos',
      leadName: 'Ana',
      presentation: 'asistente virtual de Ponce Angulo Hermanos',
      agentName: null,
      qualification: {},
      locale: 'es-MX',
      timeZone: 'America/Mexico_City',
      card,
    });

    expect(text).toContain('\\u003cscript>');
    expect(text).toContain('Roma \\u003cb>');
    expect(text).toContain('Casa \\u003cLirio>');
    expect(text).not.toContain('<script>');
    expect(text).not.toContain('<Lirio>');
    expect(text).not.toContain('<b>');
  });
});

describe('leadCard team answers', () => {
  const options = { locale: 'es-MX' as const, timeZone: 'America/Mexico_City', labels: [] };

  it('shows each answer as pregunta, respuesta and inmueble, newest first, after notas', () => {
    const card = leadCard(context({
      memory: ['nota previa'],
      answers: [
        { missing: 'Mascotas permitidas', answer: 'Sí, hasta 15 kg.', propertyName: 'Casa Roble' },
        { missing: 'Pet deposit', answer: 'No deposit is charged.', propertyName: null },
      ],
    }), options);

    expect(card.respuestas_del_equipo).toEqual([
      { pregunta: 'Mascotas permitidas', respuesta: 'Sí, hasta 15 kg.', inmueble: 'Casa Roble' },
      { pregunta: 'Pet deposit', respuesta: 'No deposit is charged.' },
    ]);
    expect(Object.keys(card).slice(-2)).toEqual(['notas', 'respuestas_del_equipo']);
  });

  it('omits the section when no answer is saved', () => {
    const card = leadCard(context(), options);
    expect(card).not.toHaveProperty('respuestas_del_equipo');
  });

  it('keeps homes and notes when a 1,000-character answer is added, and keeps the answer whole', () => {
    const answer = `Sí ${'palabra '.repeat(110)}`.trim().slice(0, 1_000);
    const card = leadCard(context({
      memory: ['nota uno'],
      interests: [{
        property_id: 'home-1', name: 'Casa Roble', place: 'Roma Norte', active: true,
        interested: true, offered: false,
      }],
      answers: [{ missing: 'Detalle de la renta', answer, propertyName: null }],
    }), options);

    expect(card.viviendas).toEqual([{ property_id: 'home-1', nombre: 'Casa Roble', lugar: 'Roma Norte', estado: 'interesado' }]);
    expect(card.notas).toEqual(['nota uno']);
    expect(card.respuestas_del_equipo?.[0]?.respuesta).toBe(answer);
  });

  it('keeps the newest answers when many long answers exceed their cap', () => {
    const answers = Array.from({ length: 8 }, (_, index) => ({
      missing: `Pregunta ${index + 1}`,
      answer: `${index + 1} ${'x'.repeat(400)}`,
      propertyName: null,
    }));
    const card = leadCard(context({ answers }), options);

    const kept = card.respuestas_del_equipo ?? [];
    expect(JSON.stringify(kept).length).toBeLessThanOrEqual(1_500);
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(answers.length);
    expect(kept[0]?.pregunta).toBe('Pregunta 1');
    expect(kept.every((entry) => entry.respuesta === answers[Number(entry.pregunta.split(' ')[1]) - 1]!.answer)).toBe(true);
  });

  it('cuts a long question at a word end to 200 characters and keeps its answer whole', () => {
    const question = Array.from({ length: 60 }, () => 'palabra').join(' ');
    const card = leadCard(context({
      answers: [{ missing: question, answer: 'Sí, incluido.', propertyName: null }],
    }), options);

    const [entry] = card.respuestas_del_equipo ?? [];
    expect(entry?.pregunta.length).toBeLessThanOrEqual(200);
    expect(entry?.pregunta.length).toBeGreaterThan(190);
    expect(entry?.pregunta.endsWith('palabra')).toBe(true);
    expect(entry?.respuesta).toBe('Sí, incluido.');
  });
});

describe('handoffNote', () => {
  const options = { locale: 'es-MX' as const, timeZone: 'America/Mexico_City', labels };
  const message = (body: string, minutes: number) => ({
    id: `m-${minutes}`,
    conversationId: 'c-1',
    direction: 'inbound',
    channel: 'chat',
    service: null,
    body,
    attachments: [],
    status: 'received',
    logged: false,
    createdAt: new Date(Date.UTC(2030, 0, 1, 12, minutes)),
    sentBy: { type: 'system' as const, id: 'lead' },
    meta: {},
    version: 1,
    deletedAt: null,
    replyTo: null,
  });
  const full = () => context({
    lead: {
      ...context().lead,
      qualification: {
        operation: 'rental',
        kind: 'unit',
        subtype: 'apartment',
        budget_max: 30000,
        currency: 'MXN',
        zone: 'Polanco',
        bedrooms_min: 2,
        bathrooms_min: 1,
        timing: 'este mes',
      },
    },
    conversations: [{
      id: 'c-1', channel: 'chat', leadAddress: null, lastInboundAt: null,
      optOutRequestedAt: null, listening: false, tags: ['complaint', 'seller'],
    }],
    interests: [
      { property_id: 'home-1', name: 'Casa Lirio', place: null, active: true, interested: true, offered: false },
      { property_id: 'home-2', name: 'Torre Sol', place: null, active: true, interested: false, offered: true },
    ],
    visits: [{
      activityId: 'visit-1',
      startsAt: new Date('2030-01-07T16:00:00.000Z'),
      propertyId: 'home-1',
      propertyName: 'Casa Lirio',
    }],
    messages: [message('Quiero rentar en Polanco, ¿tienen algo con alberca?', 5)],
  });

  it('builds the note in order, one Spanish line each, from the card and the stored facts', () => {
    const note = handoffNote(full(), options, {
      note: 'Quiere financiamiento.',
      questions: ['¿Tiene alberca?'],
    })!;
    const [model, busca, inmuebles, visita, preguntas, etiquetas, extra] = note.split('\n');

    expect(model).toBe('Quiere financiamiento.');
    expect(busca).toBe('Busca: Renta, Depto, hasta 30,000 MXN, Polanco, 2 recámaras, 1 baños completos, este mes');
    expect(inmuebles).toBe('Inmuebles: Casa Lirio, Torre Sol');
    expect(visita).toMatch(/^Visita: .+ en Casa Lirio$/u);
    expect(preguntas).toBe('Preguntas abiertas: ¿Tiene alberca?');
    expect(etiquetas).toBe('Etiquetas: queja, vendedor');
    expect(extra).toBeUndefined();
  });

  it('adds the lead message as the last line only when the model gave no note', () => {
    const note = handoffNote(full(), options, { note: null, questions: [] })!;

    expect(note.split('\n').at(-1)).toBe('Último mensaje: «Quiero rentar en Polanco, ¿tienen algo con alberca?»');
    expect(note).toContain('Etiquetas: queja, vendedor');
  });

  it('leaves out lines without data, so a lead with only one message gets a one-line note', () => {
    expect(handoffNote(context({ messages: [message('Hola', 1)] }), options, { note: null, questions: [] }))
      .toBe('Último mensaje: «Hola»');
  });

  it('shows the newest past visit with its result when nothing is upcoming', () => {
    const note = handoffNote(context({
      pastVisits: [{
        startsAt: new Date('2029-12-02T16:00:00.000Z'),
        propertyId: 'home-2',
        propertyName: 'Casa Roble',
        result: 'no_show',
      }],
    }), options, { note: null, questions: [] });

    expect(note).toMatch(/^Visita: .+ en Casa Roble \(no_asistio\)$/mu);
  });

  it('lists up to three homes by name and leaves out homes no longer available', () => {
    const home = (id: string, active: boolean) => ({
      property_id: id, name: `Casa ${id}`, place: null, active, interested: true, offered: false,
    });
    const note = handoffNote(context({
      interests: [home('a', false), home('b', true), home('c', true), home('d', true), home('e', true)],
    }), options, { note: null, questions: [] });

    expect(note).toBe('Inmuebles: Casa b, Casa c, Casa d');
  });

  it('names each home once, so two homes with one name plus a third list two names', () => {
    const home = (id: string, name: string) => ({
      property_id: id, name, place: null, active: true, interested: true, offered: false,
    });
    const note = handoffNote(context({
      interests: [home('p1', 'Torre A - 1104'), home('p2', 'Torre A - 1104'), home('p3', 'Casa Norte')],
    }), options, { note: null, questions: [] });

    expect(note).toBe('Inmuebles: Torre A - 1104, Casa Norte');
  });

  it('keeps the model note alone when it gave one, and never leaves contact data in the note', () => {
    const withContacts = context({
      contacts: [
        { kind: 'email', value: 'ana@example.com' },
        { kind: 'phone', value: '+525512345678' },
      ],
      messages: [message('Escríbeme a ana@example.com o al 5512345678', 5)],
    });

    expect(handoffNote(withContacts, options, { note: 'Pide\nque la llamen.', questions: [] }))
      .toBe('Pide que la llamen.');
    expect(handoffNote(withContacts, options, { note: null, questions: [] }))
      .toBe('Último mensaje: «Escríbeme a [contacto] o al [contacto]»');
  });

  it('cuts the message quote first when the note is over 1,000 characters', () => {
    const zone = Array.from({ length: 180 }, () => 'Polanco').join(' ');
    const note = handoffNote(context({
      lead: { ...context().lead, qualification: { zone: zone.slice(0, 900) } },
      messages: [message(Array.from({ length: 60 }, () => 'palabra').join(' '), 5)],
    }), options, { note: null, questions: [] })!;

    const lines = note.split('\n');
    expect(note.length).toBeLessThanOrEqual(1_000);
    expect(lines[0]!.startsWith('Busca: ')).toBe(true);
    expect(lines[0]!.length).toBeGreaterThan(900);
    expect(lines[1]).toMatch(/^Último mensaje: «palabra( palabra)*»$/u);
    expect(lines[1]!.length).toBeLessThan(120);
  });

  it('drops whole lines before it cuts the model note', () => {
    const note = handoffNote(context({
      lead: { ...context().lead, qualification: { zone: 'z'.repeat(990) } },
      messages: [message('Hola', 5)],
    }), options, { note: 'Nota del modelo.', questions: [] });

    expect(note).toBe('Nota del modelo.');
  });

  it('returns no note when no line has data', () => {
    expect(handoffNote(context(), options, { note: null, questions: [] })).toBeNull();
  });
});

describe('cambios on the card', () => {
  const changedAt = new Date('2026-12-20T15:30:00Z');
  const priceChange = (overrides: Partial<PropertyChange> = {}): PropertyChange => ({
    property_id: 'home-1',
    field: 'price',
    operation: 'sale',
    rental_period: null,
    old_value: { amount: 3_000_000, currency: 'MXN', on_request: false },
    new_value: { amount: 2_800_000, currency: 'MXN', on_request: false },
    changed_at: changedAt,
    ...overrides,
  });
  const interested = context({
    interests: [{ property_id: 'home-1', name: 'Casa Azul', place: null, active: true, interested: true, offered: false }],
  });
  const options = { locale: 'es-MX' as const, timeZone: 'America/Mexico_City', labels };

  it('shows the change of a home on the card with old and new price and when', () => {
    const card = leadCard(interested, options, [priceChange()]);

    expect(card.cambios).toEqual([{
      property_id: 'home-1',
      nombre: 'Casa Azul',
      que: 'precio venta',
      antes: '3,000,000 MXN',
      ahora: '2,800,000 MXN',
      cuando: new Intl.DateTimeFormat('es-MX', {
        dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Mexico_City',
      }).format(changedAt),
    }]);
  });

  it('has no section without changes or with a change of a home outside the card', () => {
    expect(leadCard(interested, options)).not.toHaveProperty('cambios');
    expect(leadCard(interested, options, [priceChange({ property_id: 'home-9' })])).not.toHaveProperty('cambios');
  });

  it('shows a sold home as ya_no_disponible plus its availability change', () => {
    const soldContext = context({
      interests: [{ property_id: 'home-1', name: 'Casa Azul', place: null, active: false, interested: true, offered: false }],
    });
    const card = leadCard(soldContext, options, [{
      ...priceChange(),
      field: 'active',
      operation: null,
      old_value: true,
      new_value: false,
    }]);

    expect(card.viviendas).toEqual([expect.objectContaining({ property_id: 'home-1', estado: 'ya_no_disponible' })]);
    expect(card.cambios).toEqual([expect.objectContaining({
      que: 'disponibilidad', antes: 'disponible', ahora: 'no disponible',
    })]);
  });

  it('shows the anchor home even when the card does not list it, at most five, newest first', () => {
    const anchored = context({
      lead: { ...context().lead, anchorPropertyId: 'anchor' },
      interests: interested.interests,
    });
    const many = Array.from({ length: 7 }, (_, index) => priceChange({
      property_id: index === 0 ? 'anchor' : 'home-1',
      changed_at: new Date(changedAt.getTime() - index * 60_000),
    }));

    const card = leadCard(anchored, options, many);

    expect(card.cambios).toHaveLength(5);
    expect(card.cambios![0]).toMatchObject({ property_id: 'anchor' });
    expect(card.cambios![0]).not.toHaveProperty('nombre');
  });

  it('writes the date of the change in English for an en-US card', () => {
    const card = leadCard(interested, { ...options, locale: 'en-US' }, [priceChange()]);

    expect(card.cambios![0]!.cuando).toBe(new Intl.DateTimeFormat('en-US', {
      dateStyle: 'medium', timeStyle: 'short', hourCycle: 'h23', timeZone: 'America/Mexico_City',
    }).format(changedAt));
  });
});
