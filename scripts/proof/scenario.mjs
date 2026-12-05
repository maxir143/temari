// Drives the whole attention workflow against the real public API.
// Providers are local fakes; the assistant and all core commands are real.
import { createHmac, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync, writeFileSync, chmodSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const STATE = process.env.PROOF_STATE ?? join(homedir(), 'temari-staging', 'state');
const API = process.env.PROOF_API ?? 'http://localhost:3000';
const PUBLIC_URL = process.env.PROOF_PUBLIC_URL ?? API;
const FAKE_TWILIO = process.env.PROOF_FAKE_TWILIO ?? 'http://localhost:8026';
const FAKE_WEBHOOK = process.env.PROOF_FAKE_WEBHOOK ?? 'http://localhost:8028';
const DEV_LOG = process.env.PROOF_DEV_LOG ?? join(STATE, 'dev.log');
const PROJECT = process.env.PROOF_COMPOSE_PROJECT ?? 'temari-dev';
const PGUSER = process.env.PROOF_POSTGRES_USER ?? 'temari';
const PGDB = process.env.PROOF_POSTGRES_DB ?? 'temari';

// One subaccount SID belongs to one Account, so every proof run gets a fresh one.
const TWILIO_SID = `AC${randomBytes(16).toString('hex')}`;
const TWILIO_TOKEN = 'proof-twilio-token';
const TWILIO_FROM = '+15551234567';
const PANEL_ORIGIN = 'http://localhost:8080';
const DEFAULT_REPLIES = [
  'Hola, busco una propiedad',
  'Tengo presupuesto y puedo ver esta semana',
  'Sí, me gustaría agendar una cita',
];

function usage() {
  console.log(`usage: proof.sh run [--csv path] [--limit n] [--replies "a|b|c"]
  --csv       CSV with a header row (default: scripts/proof/fixtures/leads.csv)
  --limit     max leads to drive (default: 2)
  --replies   pipe-separated lead messages per driven lead`);
}

const args = process.argv.slice(2);
if (args.includes('--help')) { usage(); process.exit(0); }
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const csvPath = resolve(ROOT, opt('--csv', 'scripts/proof/fixtures/leads.csv'));
const limit = Number(opt('--limit', '2'));
const replies = opt('--replies', DEFAULT_REPLIES.join('|')).split('|').filter(Boolean);
if (!Number.isInteger(limit) || limit < 1) throw new Error('--limit must be a positive integer');
if (!replies.length) throw new Error('at least one scripted reply is required');

const pause = (ms) => new Promise((done) => setTimeout(done, ms));
let stepNumber = 0;
const step = (label) => console.log(`${String(++stepNumber).padStart(2, '0')} ${label}`);

async function waitFor(label, check, timeoutMs = 60_000, pollMs = 400) {
  const deadline = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await pause(pollMs);
  }
  throw new Error(`${label} timed out after ${timeoutMs / 1000}s${last ? `: ${last}` : ''}`);
}

async function post(path, body, headers = {}) {
  const response = await fetch(`${API}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`POST ${path} -> ${response.status} ${text.slice(0, 400)}`);
  return { json: text ? JSON.parse(text) : {}, headers: response.headers };
}

const command = (name, input, headers = {}) => post(`/v1/commands/${name}`, input, headers);
const query = (name, input, headers = {}) => post(`/v1/queries/${name}`, input, headers);
const bearer = (key) => ({ Authorization: `Bearer ${key}` });
const session = (cookie) => ({ Cookie: cookie, Origin: PANEL_ORIGIN });

async function getJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`GET ${url} -> ${response.status}`);
  return response.json();
}

function psqlScalar(sql) {
  return execFileSync('docker', [
    'compose', '-p', PROJECT, 'exec', '-T', 'postgres',
    'psql', '-U', PGUSER, '-d', PGDB, '-tA', '-c', sql,
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i += 1; } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field.replace(/\r$/, '')); rows.push(row); row = []; field = ''; }
    else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const [headers, ...data] = rows.filter((r) => r.some((cell) => cell.trim() !== ''));
  if (!headers) throw new Error('CSV is empty');
  return data.map((cells) => Object.fromEntries(headers.map((h, i) => [h, cells[i] ?? ''])));
}

/** Dev prints OTP mail as `MAIL> {json}`. Only read log bytes written after the request. */
async function otp(email, offset) {
  return waitFor(`OTP for ${email}`, () => {
    if (!statSync(DEV_LOG, { throwIfNoEntry: false })) return null;
    const bytes = readFileSync(DEV_LOG);
    const fresh = bytes.subarray(offset).toString('utf8');
    const lines = fresh.split('\n').filter((line) => line.includes('MAIL> ')
      && line.includes(`"to":"${email}"`));
    const last = lines.at(-1);
    const match = last?.match(/MAIL> (\{.*\})/);
    if (!match) return null;
    const code = JSON.parse(match[1]).text?.match(/[0-9]{6}/)?.[0];
    return /^[0-9]{6}$/.test(code ?? '') ? code : null;
  }, 45_000);
}

function twilioSignature(url, params) {
  const body = Object.keys(params).sort().map((key) => `${key}${params[key]}`).join('');
  return createHmac('sha1', TWILIO_TOKEN).update(`${url}${body}`).digest('base64');
}

async function inbound(connectionId, fromPhone, body, sid) {
  const path = `/v1/inbound/twilio/${connectionId}`;
  const params = {
    AccountSid: TWILIO_SID,
    Body: body,
    From: `whatsapp:${fromPhone}`,
    MessageSid: sid,
  };
  const signature = twilioSignature(`${PUBLIC_URL.replace(/\/$/, '')}${path}`, params);
  const response = await fetch(`${API}${path}`, {
    method: 'POST',
    headers: {
      'X-Twilio-Signature': signature,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(params).toString(),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`twilio inbound -> ${response.status} ${text.slice(0, 300)}`);
}

const fakeTwilio = () => getJson(`${FAKE_TWILIO}/requests`);
const fakeWebhook = () => getJson(`${FAKE_WEBHOOK}/requests`);
const freeFormTo = (requests, phone, body) => requests.some((r) =>
  r.body?.To === `whatsapp:${phone}` && r.body?.Body === body);
const templateTo = (requests, phone) => requests.some((r) =>
  r.body?.To === `whatsapp:${phone}` && Boolean(r.body?.ContentSid));
const freeFormAfter = (requests, phone, before) => requests.slice(before).some((r) =>
  r.body?.To === `whatsapp:${phone}` && Boolean(r.body?.Body) && !r.body?.ContentSid);

const modelCalls = (leadId) =>
  Number(psqlScalar(`select count(*) from model_calls
    where lead_id = '${leadId}' and outcome = 'ok'`));
const leaseClear = (leadId) =>
  psqlScalar(`select assistant_run_id is null from leads where id = '${leadId}'`) === 't';
const outboxSettled = (leadId) => Number(psqlScalar(`select count(*) from outbox
  where status <> 'done' and (subject = 'lead/${leadId}'
    or envelope->'data'->>'lead_id' = '${leadId}')`)) === 0;

async function waitReply(phone, before, callsBefore, leadId) {
  await waitFor(`assistant reply for ${phone}`, async () => {
    const requests = await fakeTwilio();
    return freeFormAfter(requests, phone, before) && modelCalls(leadId) > callsBefore;
  }, 150_000);
  return modelCalls(leadId);
}

step('health');
await getJson(`${API}/health`);
const twilioBaseline = (await fakeTwilio()).length;
const webhookBaseline = (await fakeWebhook()).length;

const email = `proof-${Date.now()}@ejemplo.test`;
step(`signup ${email}`);
let logOffset = statSync(DEV_LOG, { throwIfNoEntry: false })?.size ?? 0;
await command('auth.otp_request', { email });
const firstCode = await otp(email, logOffset);
logOffset = statSync(DEV_LOG).size;
const signup = (await command('auth.otp_verify', {
  email,
  code: firstCode,
  account: { name: 'Temari Proof', country: 'MX', timezone: 'America/Mexico_City' },
})).json;
const { api_key: apiKey, account_id: accountId, user_id: userId } = signup;
if (!apiKey) throw new Error('otp_verify did not return an api_key');
const auth = bearer(apiKey);

step('panel session');
await command('auth.otp_request', { email });
const sessionCode = await otp(email, logOffset);
logOffset = statSync(DEV_LOG).size;
const sessionVerify = await command('auth.otp_verify', {
  email, code: sessionCode, account_id: accountId, session: true,
}, { Origin: PANEL_ORIGIN });
const cookie = sessionVerify.headers.get('set-cookie')?.match(/tmr_session=[^;]+/)?.[0];
if (!cookie) throw new Error('panel session has no tmr_session cookie');
const panel = session(cookie);

step('BYOK secret and chat slot');
const byokKey = process.env.PROOF_BYOK_API_KEY;
const modelId = process.env.PROOF_MODEL;
if (!byokKey || !modelId) {
  throw new Error('PROOF_BYOK_API_KEY and PROOF_MODEL are required in .env.dev');
}
const storedKey = (await command('secret.set', {
  provider: 'openai', label: 'assistant', value: byokKey,
}, auth)).json;
const keyState = (await query('secret.get', { secret_id: storedKey.secret_id }, auth)).json;
if (keyState.last4 !== storedKey.last4 || keyState.version !== 1 || keyState.in_use) {
  throw new Error('secret.get did not report the stored key metadata');
}
await command('model_slot.set', {
  slot: 'chat', secret_id: storedKey.secret_id, model_id: modelId,
}, auth);
const slots = (await query('model_slot.list', {}, auth)).json;
if (slots.items.find((slot) => slot.slot === 'chat')?.model_id !== modelId) {
  throw new Error('model_slot.list did not report the chat binding');
}

step('fake Twilio connection');
const twilio = (await command('connection.connect_twilio', {
  name: 'Proof WhatsApp',
  account_sid: TWILIO_SID,
  auth_token: TWILIO_TOKEN,
  whatsapp_from: TWILIO_FROM,
}, auth)).json;
const connectionId = twilio.connection_id;

step('webhook notifications');
const webhook = (await command('webhook.create', {
  url: `${FAKE_WEBHOOK}/hook`,
  event_types: [
    'temari.lead.ingested.v1',
    'temari.lead.handed_off.v1',
    'temari.lead.qualified.v1',
    'temari.appointment.booked.v1',
    'temari.message.status_changed.v1',
    'temari.inbound.blocked.v1',
  ],
}, auth)).json;

step('agent availability');
await command('availability.set', {
  user_id: userId,
  timezone: 'America/Mexico_City',
  slots: Array.from({ length: 7 }, (_, weekday) => ({
    weekday, start_minute: 8 * 60, end_minute: 20 * 60,
  })),
}, auth);

step(`CSV import ${csvPath}`);
const csv = readFileSync(csvPath, 'utf8');
const rows = parseCsv(csv);
const mapping = {
  name: 'name',
  phones: ['phone'],
  emails: ['email'],
  attributes: ['zona', 'presupuesto'],
};
for (const header of [mapping.name, ...mapping.phones, ...mapping.emails, ...mapping.attributes]) {
  if (!(header in (rows[0] ?? {}))) throw new Error(`CSV has no header "${header}"`);
}
const imported = (await command('lead.import_csv', { csv, mapping }, auth)).json;
if (imported.accepted < 1) throw new Error(`CSV imported no leads: ${JSON.stringify(imported)}`);

const leads = await waitFor('CSV leads to be mapped', async () => {
  const items = (await query('lead.list', { limit: 100 }, auth)).json.items;
  const withPhone = items.filter((lead) => lead.primary_phone);
  return withPhone.length >= Math.min(limit, imported.accepted) ? withPhone.slice(0, limit) : null;
}, 90_000);
if (leads.length < 1) throw new Error('no imported lead has a phone');

let assistantReplies = 0;
for (const [index, lead] of leads.entries()) {
  step(`lead ${index + 1}/${leads.length}: ${lead.name ?? lead.id}`);
  const phone = lead.primary_phone.replace(/\s/g, '');
  await waitFor(`first contact for ${phone}`, async () =>
    templateTo((await fakeTwilio()).slice(twilioBaseline), phone), 90_000);
  await waitFor(`assistant lease clear for ${phone}`, () => leaseClear(lead.id), 60_000);
  for (const [turn, body] of replies.entries()) {
    const before = (await fakeTwilio()).length;
    const callsBefore = modelCalls(lead.id);
    await inbound(connectionId, phone, body, `SM${String(index + 1).padStart(2, '0')}${String(turn + 1).padStart(2, '0')}${'a'.repeat(26)}`);
    const calls = await waitReply(phone, before, callsBefore, lead.id);
    assistantReplies += 1;
    console.log(`       reply ${turn + 1}: model_calls=${calls}`);
    await waitFor(`assistant lease clear for ${phone}`, () => leaseClear(lead.id), 60_000);
  }
}

step('human takeover');
const taken = leads[0];
const takenPhone = taken.primary_phone.replace(/\s/g, '');
const leadBefore = (await query('lead.get', { lead_id: taken.id }, panel)).json;
if (leadBefore.assistant_state !== 'active') {
  throw new Error(`expected active assistant, got ${leadBefore.assistant_state}`);
}
await command('lead.handoff', { lead_id: taken.id, reason: 'proof: human takes over' }, panel);
const callsAtHandoff = modelCalls(taken.id);
await inbound(connectionId, takenPhone, '¿Alguien puede ayudarme?', `SM${'b'.repeat(32)}`);
await waitFor('handoff inbound settled', () => outboxSettled(taken.id) && leaseClear(taken.id), 90_000);
if (modelCalls(taken.id) !== callsAtHandoff) throw new Error('assistant ran while handed off');
const humanBody = 'Sí, soy un agente. ¿Qué necesita?';
await command('message.send', {
  lead_id: taken.id, channel: 'whatsapp', connection_id: connectionId, body: humanBody,
}, panel);
await waitFor('human send', async () => freeFormTo(await fakeTwilio(), takenPhone, humanBody), 60_000);
await waitFor('outbox settled before resume', () => outboxSettled(taken.id), 90_000);
await command('lead.assistant_resume', { lead_id: taken.id }, panel);
const beforeResume = (await fakeTwilio()).length;
const callsBeforeResume = modelCalls(taken.id);
await inbound(connectionId, takenPhone,
  'Ya quedó resuelto. Quiero continuar contigo, asistente; mi presupuesto es 2M.',
  `SM${'c'.repeat(32)}`);
const resumed = await waitFor('assistant engagement after resume', async () => {
  if (modelCalls(taken.id) <= callsBeforeResume) return null;
  const requests = await fakeTwilio();
  if (freeFormAfter(requests, takenPhone, beforeResume)) return 'replied';
  const state = (await query('lead.get', { lead_id: taken.id }, panel)).json.assistant_state;
  return state === 'handoff' ? 'handed_off' : null;
}, 150_000);
console.log(`       handoff -> human reply -> resume -> ${resumed}: ok`);

step('appointment');
const mxDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date(Date.now() + 36 * 60 * 60 * 1000));
const bookedLead = leads[1] ?? leads[0];
const booked = (await command('appointment.book', {
  lead_id: bookedLead.id,
  user_id: userId,
  starts_at: `${mxDate}T11:00:00-06:00`,
  note: 'Cita de prueba proof',
}, auth)).json;
const afterBooking = (await query('lead.get', { lead_id: bookedLead.id }, auth)).json;
if (!afterBooking.appointments.some((a) => a.id === booked.activity_id)) {
  throw new Error('booked appointment is not visible in lead.get');
}
console.log(`       ${afterBooking.stage}: ${booked.starts_at}`);

step('failure notification');
const adsConnection = (await command('connection.create', {
  source: 'google_ads', name: 'Proof Google Ads',
}, auth)).json;
const fixture = JSON.parse(readFileSync(join(
  ROOT, 'packages/adapters/src/google-ads/fixtures/lead-no-contact.json',
), 'utf8'));
fixture.google_key = adsConnection.secret;
const adsResponse = await fetch(`${API}/v1/inbound/google_ads/${adsConnection.connection_id}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(fixture),
});
if (!adsResponse.ok) throw new Error(`google ads webhook -> ${adsResponse.status}`);
const blocked = await waitFor('inbound.blocked delivery', () => fakeWebhook().then((requests) =>
  requests.slice(webhookBaseline).find((r) => r.body?.includes('"temari.inbound.blocked.v1"'))), 90_000);
const envelope = JSON.parse(blocked.body);
const signed = `${envelope.id}.${blocked.headers['webhook-timestamp']}.${blocked.body}`;
const expected = createHmac('sha256',
  Buffer.from(webhook.secret.replace(/^whsec_/, ''), 'base64')).update(signed).digest('base64');
if (blocked.headers['webhook-signature'] !== `v1,${expected}`) {
  throw new Error('webhook signature mismatch');
}

step('BYOK rotation');
const rotatedKey = (await command('secret.rotate', {
  secret_id: storedKey.secret_id, value: byokKey,
}, auth)).json;
if (rotatedKey.version !== storedKey.version + 1) throw new Error('key version did not advance');
const rotatedLead = leads[1] ?? leads[0];
const rotatedPhone = rotatedLead.primary_phone.replace(/\s/g, '');
await waitFor('lease clear after rotation', () => leaseClear(rotatedLead.id), 60_000);
const beforeRotate = (await fakeTwilio()).length;
const callsBeforeRotate = modelCalls(rotatedLead.id);
await inbound(connectionId, rotatedPhone, 'Sigue, por favor', `SM${'d'.repeat(32)}`);
await waitReply(rotatedPhone, beforeRotate, callsBeforeRotate, rotatedLead.id);
assistantReplies += 1;
console.log(`       key v${storedKey.version} -> v${rotatedKey.version}, next run replied`);

step('summary');
const deliveries = (await fakeWebhook()).slice(webhookBaseline).map((r) => JSON.parse(r.body).type);
const counts = deliveries.reduce((acc, type) => ({ ...acc, [type]: (acc[type] ?? 0) + 1 }), {});
const creds = join(STATE, 'proof-creds.json');
writeFileSync(creds, JSON.stringify({
  email,
  account_id: accountId,
  user_id: userId,
  api_key: apiKey,
  session_cookie: cookie,
  webhook_secret: webhook.secret,
  twilio: { account_sid: TWILIO_SID, auth_token: TWILIO_TOKEN, from: TWILIO_FROM },
  connection_id: connectionId,
}, null, 2), { mode: 0o600 });
chmodSync(creds, 0o600);
console.log(`leads imported:        ${imported.accepted}`);
console.log(`assistant replies:     ${assistantReplies}`);
console.log(`handoff/resume:        ok`);
console.log(`BYOK key:              v${rotatedKey.version} (last4 ${rotatedKey.last4})`);
console.log(`appointment:           ${booked.starts_at}`);
console.log(`webhook deliveries:    ${Object.entries(counts).map(([k, v]) => `${k}=${v}`).join(', ') || 'none'}`);
console.log(`panel:                 ${PANEL_ORIGIN} (login ${email}; OTP in ${DEV_LOG})`);
console.log(`credentials (0600):    ${creds}`);
console.log('proof ok');

