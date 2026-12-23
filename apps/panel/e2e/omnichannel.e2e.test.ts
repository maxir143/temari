/**
 * Recorridos del hito omnichannel (report-only): walks 8, 9 y 10 de
 * `plan/PLAN.md` § "Prove — omnichannel milestone walks".
 *
 * Walk 8 es UI pura (chat propio, regresión). Walk 9 es el camino del host:
 * `lead.ingest` y luego `message.receive` por API con channel chat y service whatsapp, ref,
 * `lead_address` y `transport_ref`; el worker real del compose corre el asistente
 * → `message.reply` (queued) → `temari.message.delivery_requested.v1` con la
 * ruta capturada; el host reporta `message.delivery` y la fila pasa a sent. Walk
 * 10 comprueba el filtro por canal y la búsqueda de `lead.messages` (la bandeja
 * no tiene buscador de hilo todavía: ver FAIL). Walk 10 maneja ese buscador y el
 * selector de canal por UI.
 *
 * Aserciones blandas (`check`): cada walk anota PASS/FAIL y siempre termina.
 *
 * Modelo: el compose e2e no tiene proveedor de modelo (no hay clave hospedada y
 * el slot es por cuenta). Para que el asistente real produzca una respuesta se
 * levanta un contenedor auxiliar en la red del compose que responde la única
 * llamada OpenAI-compatible (`model-stub.mjs`). Los contenedores no alcanzan
 * puertos del host en esta máquina, así que el stub vive en la red del compose.
 * Es preparación de fixture, no una aserción rebajada.
 */
import { afterAll, beforeAll, test } from 'bun:test';
import {
  api,
  BASE,
  byRole,
  click,
  dbScalar,
  expectAccessible,
  fill,
  login,
  openView,
  saveScreenshot,
  step,
} from './lib';

const PROJECT = process.env.E2E_COMPOSE_PROJECT ?? 'temari-e2e';
/** Un walk espera turnos del worker; el flag global de 60 s no alcanza. */
const WALK_TIMEOUT = 240_000;
const EMAIL = 'e2e-walk8@ejemplo.test';
/** Texto fijo del modelo auxiliar: se busca literal en el hilo. */
const STUB_REPLY = 'Gracias por escribir, ¿en qué puedo ayudarte?';

type Notes = { walk: string; lines: string[]; failed: number };

function check(notes: Notes, label: string, ok: boolean, detail = ''): void {
  const line = `${ok ? 'PASS' : 'FAIL'} ${notes.walk} · ${label}${detail ? ` (${detail})` : ''}`;
  notes.lines.push(line);
  if (!ok) notes.failed += 1;
  console.log(line);
}

function notes(walk: string): Notes {
  return { walk, lines: [], failed: 0 };
}

function escaped(value: string): string {
  return value.replaceAll("'", "''");
}

/** Fila única por corrida: un teléfono repetido reusa el lead de la corrida anterior. */
function uniquePhone(): string {
  const part = (): string => String(Math.floor(Math.random() * 9000) + 1000);
  return `+52 55 ${part()} ${part()}`;
}

/** Marca de corrida para que el cuerpo no choque con el de una corrida previa. */
function runTag(): string {
  return crypto.randomUUID().slice(0, 8);
}

/** expectAccessible que anota en vez de abortar el walk. */
async function checkAccessible(view: Bun.WebView, walk: Notes, label: string): Promise<void> {
  try {
    await expectAccessible(view, label);
    check(walk, `a11y: ${label} sin violaciones WCAG`, true);
  } catch (error) {
    check(walk, `a11y: ${label} sin violaciones WCAG`, false,
      error instanceof Error ? error.message.replace(/\s+/g, ' ').slice(0, 400) : String(error));
  }
}

async function sh(args: string[]): Promise<string> {
  const proc = Bun.spawn(args, { stdout: 'pipe', stderr: 'pipe' });
  const [out, err] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  if (await proc.exited !== 0) throw new Error(`${args.join(' ')} failed: ${err.trim()}`);
  return out.trim();
}

function shSync(args: string[]): void {
  Bun.spawnSync(args, { stdout: 'pipe', stderr: 'pipe' });
}

/** Polls `sql` until it returns `expected`; returns what it last saw. */
async function waitForDb(sql: string, expected: string, timeoutMs = 90_000): Promise<{
  ok: boolean;
  value: string;
}> {
  const deadline = Date.now() + timeoutMs;
  let value = '';
  while (Date.now() < deadline) {
    value = await dbScalar(sql);
    if (value === expected) return { ok: true, value };
    await Bun.sleep(1_000);
  }
  return { ok: false, value };
}

async function waitForBody(
  view: Bun.WebView,
  selector: string,
  text: string,
  timeoutMs = 60_000,
): Promise<{ ok: boolean; body: string }> {
  const deadline = Date.now() + timeoutMs;
  let body = '';
  while (Date.now() < deadline) {
    body = await view.evaluate(
      `(document.querySelector(${JSON.stringify(selector)})?.innerText ?? '')`,
    ) as string;
    // innerText refleja el CSS uppercase de los rótulos: comparar sin mayúsculas.
    if (body.toLowerCase().includes(text.toLowerCase())) return { ok: true, body };
    await Bun.sleep(500);
  }
  return { ok: false, body };
}

/** Container IP on the compose network: containers cannot reach host ports here. */
async function containerIp(name: string): Promise<string> {
  const ip = await sh([
    'docker', 'inspect', '-f',
    '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', name,
  ]);
  if (!ip) throw new Error(`container ${name} has no network address`);
  return ip;
}

async function workerImage(): Promise<string> {
  const image = await sh([
    'docker', 'ps',
    '--filter', `label=com.docker.compose.project=${PROJECT}`,
    '--filter', 'label=com.docker.compose.service=worker',
    '--format', '{{.Image}}',
  ]);
  if (!image) throw new Error(`no worker container in project ${PROJECT}`);
  return image.split('\n')[0] as string;
}

async function startModelStub(): Promise<{ name: string; baseUrl: string }> {
  const name = `${PROJECT}-modelstub`;
  shSync(['docker', 'rm', '-f', name]);
  const image = await workerImage();
  await sh([
    'docker', 'run', '--rm', '-d',
    '--name', name,
    '--network', `${PROJECT}_default`,
    '-v', `${import.meta.dir}/model-stub.mjs:/stub.mjs:ro`,
    '-e', 'STUB_PORT=4599',
    '-e', `STUB_REPLY=${STUB_REPLY}`,
    image, 'node', '/stub.mjs',
  ]);
  // `--rm` only removes on exit: anything that fails after the launch would leak it.
  try {
    const ip = await containerIp(name);
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const logs = await sh(['docker', 'logs', name]).catch(() => '');
      if (logs.includes('listening')) return { name, baseUrl: `http://${ip}:4599/v1` };
      await Bun.sleep(500);
    }
    throw new Error(`model stub ${name} did not start`);
  } catch (error) {
    shSync(['docker', 'rm', '-f', name]);
    throw error;
  }
}

/** Binds the account's chat slot to the stub endpoint through the real commands. */
async function bindStubModel(view: Bun.WebView, baseUrl: string): Promise<void> {
  const secret = await api(view, '/v1/commands/secret.set', {
    provider: 'openai_compatible',
    label: `e2e-stub-${Date.now()}`,
    value: 'e2e-stub-key-0001',
    metadata: { base_url: baseUrl },
  });
  if (secret.status !== 200) {
    throw new Error(`secret.set devolvió ${secret.status}: ${JSON.stringify(secret.body)}`);
  }
  const secretId = (secret.body as { secret_id?: string }).secret_id;
  if (typeof secretId !== 'string') throw new Error(`secret.set sin id: ${JSON.stringify(secret.body)}`);
  const slot = await api(view, '/v1/commands/model_slot.set', {
    slot: 'chat',
    secret_id: secretId,
    model_id: 'e2e-stub',
  });
  if (slot.status !== 200) {
    throw new Error(`model_slot.set devolvió ${slot.status}: ${JSON.stringify(slot.body)}`);
  }
}

/** Inbound from the host: the host owns the transport and calls message.receive. */
async function receiveWhatsapp(
  view: Bun.WebView,
  input: { leadId: string; address: string; body: string; transportRef: string },
): Promise<{ messageId: string }> {
  const { status, body } = await api(view, '/v1/commands/message.receive', {
    lead_id: input.leadId,
    body: input.body,
    channel: 'chat', service: 'whatsapp',
    ref_source: 'host_whatsapp',
    ref_id: `host-msg-${crypto.randomUUID()}`,
    lead_address: input.address,
    transport_ref: input.transportRef,
  });
  if (status !== 200) throw new Error(`message.receive devolvió ${status}: ${JSON.stringify(body)}`);
  const messageId = (body as { message_id?: string }).message_id;
  if (typeof messageId !== 'string') {
    throw new Error(`message.receive sin id: ${JSON.stringify(body)}`);
  }
  return { messageId };
}

async function seedLead(
  view: Bun.WebView,
  lead: { name: string; contact: { kind: 'phone' | 'email'; value: string } },
): Promise<string> {
  const { status, body } = await api(view, '/v1/commands/lead.ingest', {
    name: lead.name,
    contacts: [lead.contact],
    source: 'api',
    ref_source: 'e2e',
    ref_id: `e2e-omni-${crypto.randomUUID()}`,
  });
  if (status !== 200) throw new Error(`lead.ingest devolvió ${status}: ${JSON.stringify(body)}`);
  const leadId = (body as { lead_id?: string }).lead_id;
  if (typeof leadId !== 'string') throw new Error(`lead.ingest sin id: ${JSON.stringify(body)}`);
  return leadId;
}

async function openLeadThread(view: Bun.WebView, leadId: string, stage: string): Promise<string> {
  return step(view, `${stage}-open`, async () => {
    await view.navigate(`${BASE}/conversaciones/${leadId}`);
    return byRole(view, 'region', 'Conversación');
  });
}

/** Texto de cada burbuja renderizada en el hilo (rol listitem). */
async function threadBubbles(view: Bun.WebView, selector: string): Promise<string[]> {
  return view.evaluate(`(() => {
    const region = document.querySelector(${JSON.stringify(selector)});
    if (!region) return [];
    return [...region.querySelectorAll('[role="listitem"]')].map((node) => node.innerText ?? '');
  })()`) as Promise<string[]>;
}

/** Polls the rendered bubbles until `predicate` holds (el hilo se refresca por sondeo). */
async function waitForBubbles(
  view: Bun.WebView,
  selector: string,
  predicate: (texts: string[]) => boolean,
  timeoutMs = 25_000,
): Promise<{ ok: boolean; texts: string[] }> {
  const deadline = Date.now() + timeoutMs;
  let texts = await threadBubbles(view, selector);
  while (!predicate(texts) && Date.now() < deadline) {
    await Bun.sleep(500);
    texts = await threadBubbles(view, selector);
  }
  return { ok: predicate(texts), texts };
}

/** Message count per channel for one lead, straight from the DB. */
async function messageCounts(
  leadId: string,
): Promise<{ total: number; whatsapp: number; internal: number }> {
  const rows = await dbScalar(
    `select m.channel || ':' || coalesce(m.service, '') || '=' || count(*) from messages m
     join conversations c on c.id = m.conversation_id
     where c.lead_id = '${leadId}' group by m.channel, m.service order by m.channel, m.service`,
  );
  const map = new Map(rows.split('\n').filter(Boolean).map((row) => {
    const [pair, count] = row.split('=');
    return [pair as string, Number(count)] as const;
  }));
  return {
    total: [...map.values()].reduce((sum, count) => sum + count, 0),
    whatsapp: map.get('chat:whatsapp') ?? 0,
    internal: map.get('chat:') ?? 0,
  };
}

let view!: Bun.WebView;
let stubName = '';

beforeAll(async () => {
  view = openView();
  await step(view, 'omni-login', () => login(view, EMAIL));
  const stub = await startModelStub();
  stubName = stub.name;
  await step(view, 'omni-model', () => bindStubModel(view, stub.baseUrl));
}, WALK_TIMEOUT);

afterAll(() => {
  if (stubName) shSync(['docker', 'rm', '-f', stubName]);
  view.close();
});

test('walk 8 · chat propio: el lead escribe y el asistente responde en el chat de prueba', async () => {
  const walk = notes('walk8');

  const leadId = await step(view, 'walk8-seed', () =>
    seedLead(view, {
      name: 'Cliente Interno E2E',
      contact: { kind: 'email', value: `interno-${crypto.randomUUID()}@ejemplo.test` },
    }));

  const conversation = await step(view, 'walk8-chat', async () => {
    await view.navigate(`${BASE}/chat`);
    await byRole(view, 'heading', 'Chat de prueba');
    const region = await byRole(view, 'region', 'Conversación');
    await checkAccessible(view, walk, 'walk8 chat');
    await fill(view, 'Mensaje del lead', 'Hola');
    await click(view, 'button', 'Enviar');
    return region;
  });

  const reply = await step(view, 'walk8-reply', async () => {
    const seen = await waitForBody(view, conversation, STUB_REPLY);
    await saveScreenshot(view, 'walk8-reply');
    return seen;
  });
  check(walk, 'la burbuja del asistente aparece en el chat de prueba', reply.ok,
    reply.ok ? '' : reply.body.slice(0, 200));

  const status = await step(view, 'walk8-status', async () => {
    const seen = await waitForBody(view, conversation, 'en cola');
    await checkAccessible(view, walk, 'walk8 chat con respuesta');
    return seen;
  });
  check(walk, 'la respuesta muestra estado en cola hasta que el host reporte entrega', status.ok);

  const db = await step(view, 'walk8-db', async () => {
    const row = await waitForDb(
      `select count(*) from messages m join conversations c on c.id = m.conversation_id
       where c.lead_id = '${leadId}' and m.direction = 'outbound'
         and m.sent_by->>'type' = 'assistant' and m.body = '${escaped(STUB_REPLY)}'`,
      '1',
    );
    const state = await dbScalar(
      `select coalesce(string_agg(m.channel || ':' || m.status, ','), '')
       from messages m join conversations c on c.id = m.conversation_id
       where c.lead_id = '${leadId}' and m.direction = 'outbound'
         and m.sent_by->>'type' = 'assistant'`,
    );
    const session = await dbScalar(
      `select coalesce(string_agg(channel, ','), '') from conversations where lead_id = '${leadId}'`,
    );
    const events = await dbScalar(
      // El evento es público: `data` sobrevive al `markDone`, así que la respuesta se
      // identifica por `message_id` en el `envelope`, no por el `subject`.
      `select count(*) from outbox o
       where o.type = 'temari.message.delivery_requested.v1'
         and o.envelope->'data'->>'message_id' = (
           select m.id::text from messages m join conversations c on c.id = m.conversation_id
           where c.lead_id = '${leadId}' and m.direction = 'outbound'
             and m.sent_by->>'type' = 'assistant'
         )`,
    );
    return { row, state, session, events };
  });
  check(walk, 'DB: la respuesta es un mensaje outbound del asistente', db.row.ok,
    `count=${db.row.value}`);
  check(walk, 'DB: la respuesta queda channel=chat status=queued', db.state === 'chat:queued', db.state);
  check(walk, 'DB: la conversación es chat', db.session === 'chat', db.session);
  check(walk, 'DB: exactamente un temari.message.delivery_requested.v1 para la respuesta',
    db.events === '1', `count=${db.events}`);

  console.log(`walk8 summary: ${walk.failed === 0 ? 'all PASS' : `${walk.failed} FAIL`}`);
}, WALK_TIMEOUT);

test('walk 9 · chat/whatsapp: entrante del host → un solo hilo → respuesta → entrega', async () => {
  const walk = notes('walk9');

  const lead = await step(view, 'walk9-seed', async () => {
    const name = `Lead WhatsApp E2E ${crypto.randomUUID().slice(0, 8)}`;
    const leadId = await seedLead(view, { name, contact: { kind: 'phone', value: uniquePhone() } });
    const address = await dbScalar(
      `select value from lead_contacts where lead_id = '${leadId}' and kind = 'phone' limit 1`,
    );
    const body = `Hola, ¿sigue disponible el departamento de la colonia Roma? Ref ${runTag()}`;
    const transportRef = `host-thread-${crypto.randomUUID().slice(0, 8)}`;
    await receiveWhatsapp(view, { leadId, address, body, transportRef });
    return { leadId, name, address, body, transportRef };
  });

  const conversation = await openLeadThread(view, lead.leadId, 'walk9');

  const stored = await step(view, 'walk9-inbound-db', async () => {
    const count = await waitForDb(
      `select count(*) from messages m join conversations c on c.id = m.conversation_id
       where c.lead_id = '${lead.leadId}' and m.direction = 'inbound'
         and m.channel = 'chat' and m.service = 'whatsapp' and m.body = '${escaped(lead.body)}'`,
      '1',
    );
    const session = await dbScalar(
      `select count(*) || '|' || coalesce(string_agg(channel || '|' || coalesce(service, '') || '|' || coalesce(lead_address, ''), ','), '')
       from conversations where lead_id = '${lead.leadId}'`,
    );
    return { count, session };
  });
  check(walk, 'DB: message.receive guardó el entrante como mensaje chat/whatsapp inbound',
    stored.count.ok, `count=${stored.count.value}`);
  check(walk, 'DB: una sola conversación chat/whatsapp con la dirección del lead',
    stored.session === `1|chat|whatsapp|${lead.address}`, stored.session);

  const rendered = await step(view, 'walk9-thread-inbound', async () => {
    const seen = await waitForBody(view, conversation, lead.body);
    const bubbles = await threadBubbles(view, conversation);
    await saveScreenshot(view, 'walk9-thread');
    return { seen, bubbles };
  });
  check(walk, 'UI: el entrante de whatsapp aparece en el hilo del lead',
    rendered.seen.ok, rendered.seen.ok ? '' : rendered.seen.body.slice(0, 200));
  const firstName = lead.name.trim().split(/\s+/)[0] ?? 'Lead';
  check(walk, 'UI: la burbuja entrante se rotula con el nombre del lead',
    rendered.bubbles.some((bubble) => bubble.toLowerCase().includes(firstName.toLowerCase())
      && bubble.toLowerCase().includes(lead.body.toLowerCase())),
    `bubbles=${JSON.stringify(rendered.bubbles.map((text) => text.slice(0, 60)))}`);

  const reply = await step(view, 'walk9-reply-db', async () => {
    const queued = await waitForDb(
      `select count(*) from messages m join conversations c on c.id = m.conversation_id
       where c.lead_id = '${lead.leadId}' and m.direction = 'outbound'
         and m.sent_by->>'type' = 'assistant' and m.channel = 'chat' and m.service = 'whatsapp'
         and m.status = 'queued'`,
      '1',
      45_000,
    );
    const state = await dbScalar(
      `select coalesce(string_agg(m.channel || ':' || coalesce(m.service, '') || ':' || m.status, ','), '')
       from messages m join conversations c on c.id = m.conversation_id
       where c.lead_id = '${lead.leadId}' and m.direction = 'outbound'
         and m.sent_by->>'type' = 'assistant'`,
    );
    const linked = await dbScalar(
      `select count(*)
       from messages m join conversations c on c.id = m.conversation_id
       where c.lead_id = '${lead.leadId}' and m.direction = 'outbound'
         and m.meta->>'reply_to_message_id' = (
           select m2.id::text from messages m2 join conversations c2 on c2.id = m2.conversation_id
           where c2.lead_id = '${lead.leadId}' and m2.direction = 'inbound'
           order by m2.created_at limit 1
         )`,
    );
    const replyId = await dbScalar(
      `select coalesce(min(m.id::text), '')
       from messages m join conversations c on c.id = m.conversation_id
       where c.lead_id = '${lead.leadId}' and m.direction = 'outbound'
         and m.sent_by->>'type' = 'assistant'`,
    );
    return { queued, state, linked, replyId };
  });
  check(walk, 'DB: la respuesta del asistente queda chat/whatsapp status=queued',
    reply.queued.ok && reply.state === 'chat:whatsapp:queued', `state=${reply.state}`);
  check(walk, 'DB: la respuesta lleva reply_to_message_id del entrante',
    reply.linked === '1', `count=${reply.linked}`);

  const events = await step(view, 'walk9-outbox-db', async () => {
    // El evento es público: `data` sobrevive al `markDone`, así que la respuesta se
    // identifica por `message_id` en el `envelope`.
    const requested = await waitForDb(
      `select count(*) from outbox
       where type = 'temari.message.delivery_requested.v1'
         and subject = 'lead/${lead.leadId}'
         and envelope->'data'->>'message_id' = '${reply.replyId}'`,
      '1',
    );
    const route = await dbScalar(
      `select coalesce(string_agg(
         coalesce(envelope->'data'->>'address', '') || '|' ||
         coalesce(envelope->'data'->>'transport_ref', ''), ','), '')
       from outbox
       where type = 'temari.message.delivery_requested.v1'
         and subject = 'lead/${lead.leadId}'
         and envelope->'data'->>'message_id' = '${reply.replyId}'`,
    );
    return { requested, route };
  });
  check(walk, 'DB: outbox tiene temari.message.delivery_requested.v1 de la respuesta',
    events.requested.ok, `count=${events.requested.value}`);
  check(walk, 'DB: delivery_requested lleva address y transport_ref que envió el host',
    events.route === `${lead.address}|${lead.transportRef}`, events.route);

  const renderedReply = await step(view, 'walk9-thread-reply', async () => {
    const seen = await waitForBody(view, conversation, STUB_REPLY);
    await checkAccessible(view, walk, 'walk9 hilo con respuesta');
    await saveScreenshot(view, 'walk9-thread-reply');
    return seen;
  });
  check(walk, 'UI: el hilo muestra la respuesta del asistente',
    renderedReply.ok, renderedReply.ok ? '' : renderedReply.body.slice(0, 200));

  const receipt = await step(view, 'walk9-host-receipt', async () => {
    const delivered = await api(view, '/v1/commands/message.delivery', {
      message_id: reply.replyId,
      status: 'sent',
    });
    if (delivered.status !== 200) {
      throw new Error(`message.delivery devolvió ${delivered.status}: ${JSON.stringify(delivered.body)}`);
    }
    const sent = await waitForDb(
      `select count(*) from messages
       where id = '${reply.replyId}' and status = 'sent'`,
      '1',
      30_000,
    );
    const sentEvent = await waitForDb(
      `select count(*) from outbox
       where type = 'temari.message.sent.v1'
         and envelope->'data'->>'message_id' = '${reply.replyId}'`,
      '1',
      30_000,
    );
    const shown = await waitForBody(view, conversation, 'enviado');
    await saveScreenshot(view, 'walk9-thread-delivered');
    return { sent, sentEvent, shown };
  });
  check(walk, 'DB: el recibo del host deja la respuesta en status=sent',
    receipt.sent.ok, `count=${receipt.sent.value}`);
  check(walk, 'DB: outbox tiene temari.message.sent.v1 de la respuesta',
    receipt.sentEvent.ok, `count=${receipt.sentEvent.value}`);
  check(walk, 'UI: el hilo muestra la respuesta como enviada',
    receipt.shown.ok, receipt.shown.ok ? '' : receipt.shown.body.slice(0, 200));

  console.log(`walk9 summary: ${walk.failed === 0 ? 'all PASS' : `${walk.failed} FAIL`}`);
}, WALK_TIMEOUT);

test('walk 10 · hilo: filtro por canal y búsqueda en el cuerpo', async () => {
  const walk = notes('walk10');
  const body = `Sigo buscando, ¿está disponible todavía? Ref ${runTag()}`;

  const seeded = await step(view, 'walk10-seed', async () => {
    const name = `Lead Dos Canales E2E ${crypto.randomUUID().slice(0, 8)}`;
    const leadId = await seedLead(view, { name, contact: { kind: 'phone', value: uniquePhone() } });
    const address = await dbScalar(
      `select value from lead_contacts where lead_id = '${leadId}' and kind = 'phone' limit 1`,
    );
    await receiveWhatsapp(view, {
      leadId,
      address,
      body,
      transportRef: `host-thread-${crypto.randomUUID().slice(0, 8)}`,
    });
    const whatsapp = await waitForDb(
      `select count(*) from messages m join conversations c on c.id = m.conversation_id
       where c.lead_id = '${leadId}' and m.channel = 'chat' and m.service = 'whatsapp' and m.body = '${escaped(body)}'`,
      '1',
    );
    const internalBody = 'Mensaje interno del agente para la prueba de dos canales';
    const internal = await api(view, '/v1/commands/message.receive', {
      lead_id: leadId,
      body: internalBody,
    });
    return { leadId, whatsapp, internalBody, internalStatus: internal.status };
  });
  check(walk, 'DB: el entrante whatsapp quedó guardado antes de la prueba de filtros',
    seeded.whatsapp.ok, `count=${seeded.whatsapp.value}`);
  check(walk, 'API: message.receive interno aceptado', seeded.internalStatus === 200,
    `status=${seeded.internalStatus}`);

  const counts = await step(view, 'walk10-db', async () => {
    let current = await messageCounts(seeded.leadId);
    const deadline = Date.now() + 30_000;
    while ((current.whatsapp === 0 || current.internal === 0) && Date.now() < deadline) {
      await Bun.sleep(1_000);
      current = await messageCounts(seeded.leadId);
    }
    return current;
  });
  check(walk, 'DB: el lead tiene mensajes en dos servicios (chat + whatsapp)',
    counts.internal > 0 && counts.whatsapp > 0, JSON.stringify(counts));

  const conversation = await openLeadThread(view, seeded.leadId, 'walk10');
  const thread = await step(view, 'walk10-thread', async () => {
    const seen = await waitForBody(view, conversation, seeded.internalBody);
    const whatsappSeen = await waitForBody(view, conversation, body);
    await click(view, 'combobox', 'Canal');
    const options = await view.evaluate(
      `Array.from(document.querySelectorAll('[role="option"]')).map((node) => (node.textContent ?? '').trim())`,
    ) as string[];
    await view.press('Escape');
    await saveScreenshot(view, 'walk10-thread');
    return { seen, whatsappSeen, options };
  });
  check(walk, 'UI: el hilo muestra el mensaje interno', thread.seen.ok);
  check(walk, 'UI: el hilo muestra el mensaje de whatsapp', thread.whatsappSeen.ok);
  check(walk, 'UI: el filtro de canal rotula los canales Chat, Correo y Voz',
    thread.options.includes('Chat') && thread.options.includes('Correo') && thread.options.includes('Voz'),
    `options=${JSON.stringify(thread.options)}`);

  const filtered = await step(view, 'walk10-channel-query', async () => {
    const response = await api(view, '/v1/queries/lead.messages', {
      lead_id: seeded.leadId,
      channel: 'chat', service: 'whatsapp',
      limit: 100,
    });
    const messages = (response.body as { messages?: { channel: string; service: string | null }[] }).messages ?? [];
    return { status: response.status, messages };
  });
  check(walk, 'API: lead.messages con channel=chat y service=whatsapp devuelve solo ese par',
    filtered.status === 200 && filtered.messages.length > 0
      && filtered.messages.every((message) => message.channel === 'chat' && message.service === 'whatsapp'),
    `status=${filtered.status} count=${filtered.messages.length}`);

  const searched = await step(view, 'walk10-search-query', async () => {
    const response = await api(view, '/v1/queries/lead.messages', {
      lead_id: seeded.leadId,
      search: 'disponible',
      limit: 100,
    });
    const messages = (response.body as { messages?: { channel: string; service: string | null; body: string }[] }).messages ?? [];
    return { status: response.status, messages };
  });
  check(walk, 'API: search=disponible devuelve exactamente el mensaje de whatsapp',
    searched.status === 200 && searched.messages.length === 1
      && searched.messages[0]?.channel === 'chat' && searched.messages[0]?.service === 'whatsapp'
      && (searched.messages[0]?.body.includes('disponible') ?? false),
    `status=${searched.status} count=${searched.messages.length} bodies=${JSON.stringify(searched.messages.map((message) => message.body))}`);

  const uiSearch = await step(view, 'walk10-ui-search', async () => {
    await fill(view, 'Buscar en la conversación', 'disponible');
    const searchedUi = await waitForBubbles(view, conversation, (texts) =>
      texts.length === 1 && texts[0]!.toLowerCase().includes('disponible'));
    await saveScreenshot(view, 'walk10-ui-search');
    return searchedUi;
  });
  check(walk, 'UI: la búsqueda en el cuerpo deja solo el mensaje que coincide',
    uiSearch.ok, `bubbles=${uiSearch.texts.length} ${JSON.stringify(uiSearch.texts).slice(0, 240)}`);
  check(walk, 'UI: la búsqueda descarta el mensaje interno que no coincide',
    uiSearch.ok && !uiSearch.texts.some((text) => text.includes(seeded.internalBody)),
    `bubbles=${JSON.stringify(uiSearch.texts.map((text) => text.slice(0, 60)))}`);

  const uiChannel = await step(view, 'walk10-ui-channel', async () => {
    await fill(view, 'Buscar en la conversación', '');
    const cleared = await waitForBubbles(view, conversation, (texts) => texts.length > 1);
    await saveScreenshot(view, 'walk10-ui-clear');
    await click(view, 'combobox', 'Canal');
    await click(view, 'option', 'Chat');
    const chatChannel = await waitForBubbles(view, conversation, (texts) =>
      texts.length > 0 && texts.some((text) => text.includes(body))
        && texts.some((text) => text.includes(seeded.internalBody)));
    await saveScreenshot(view, 'walk10-ui-channel');
    return { cleared, chatChannel };
  });
  check(walk, 'UI: limpiar la búsqueda devuelve el hilo completo',
    uiChannel.cleared.ok, `bubbles=${uiChannel.cleared.texts.length}`);
  check(walk, 'UI: el filtro de canal Chat deja las burbujas de chat',
    uiChannel.chatChannel.ok,
    `bubbles=${uiChannel.chatChannel.texts.length} ${JSON.stringify(uiChannel.chatChannel.texts.map((text) => text.slice(0, 60)))}`);
  check(walk, 'UI: las burbujas de chat muestran el servicio cuando lo hay',
    uiChannel.chatChannel.texts.some((text) => text.includes(body))
      && uiChannel.chatChannel.texts.some((text) => text.toLowerCase().includes('whatsapp')),
    `bubbles=${uiChannel.chatChannel.texts.length}`);

  await step(view, 'walk10-a11y', () => checkAccessible(view, walk, 'walk10 hilo'));
  console.log(`walk10 summary: ${walk.failed === 0 ? 'all PASS' : `${walk.failed} FAIL`}`);
}, WALK_TIMEOUT);
