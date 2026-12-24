import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const MAX_WEBHOOK_BYTES = 64 * 1024;
const MAX_PAGE_BODY_BYTES = 16 * 1024;
const SIGNATURE_TOLERANCE_SECONDS = 300;
const TYPING_REFRESH_MS = 5_000;
const TYPING_IDLE_MS = 5_000;
const HOST_REF_SOURCE = 'example-host';
const DELIVERY_EVENT = 'temari.message.delivery_requested.v1';

export type Config = {
  apiUrl: string;
  apiKey: string;
  webhookSecret: string;
  port: number;
};

type Attachment = { type: string; url: string; text?: string };

type ChatMessage = { role: 'lead' | 'assistant'; text: string; attachments?: Attachment[] };

type TypingState = {
  active: boolean;
  lastSentAt: number;
  idleTimer: ReturnType<typeof setTimeout> | null;
};

export type HostState = {
  leadId: string | null;
  messages: ChatMessage[];
  seenEventIds: Set<string>;
  typing: TypingState;
};

export function createHostState(): HostState {
  return {
    // shortcut: one lead, its thread and seen event ids live in memory and are lost at restart; upgrade to storage and per-visitor sessions when the demo grows.
    leadId: null,
    messages: [],
    seenEventIds: new Set(),
    typing: { active: false, lastSentAt: 0, idleTimer: null },
  };
}

/**
 * Standard Webhooks verification: `v1,<base64 HMAC-SHA256>` over
 * `${webhook-id}.${webhook-timestamp}.${rawBody}` with a five-minute timestamp window.
 */
export function verifyWebhookSignature(
  rawBody: Buffer | string,
  headers: Record<string, string | string[] | undefined>,
  secret: string,
  nowSeconds: number = Date.now() / 1000,
): boolean {
  const id = headers['webhook-id'];
  const timestampHeader = headers['webhook-timestamp'];
  const signatureHeader = headers['webhook-signature'];
  if (typeof id !== 'string' || id.length === 0) return false;
  if (typeof timestampHeader !== 'string' || !/^\d+$/.test(timestampHeader)) return false;
  if (typeof signatureHeader !== 'string') return false;

  const timestamp = Number(timestampHeader);
  if (!Number.isInteger(timestamp) || Math.abs(nowSeconds - timestamp) > SIGNATURE_TOLERANCE_SECONDS) {
    return false;
  }
  const [version, encoded] = signatureHeader.split(',');
  if (version !== 'v1' || !encoded) return false;
  if (!secret.startsWith('whsec_')) return false;

  const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
  if (key.length === 0) return false;
  const body = typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody;
  const expected = createHmac('sha256', key)
    .update(Buffer.from(`${id}.${timestamp}.`, 'utf8'))
    .update(body)
    .digest();
  const received = Buffer.from(encoded, 'base64');
  return received.length === expected.length && timingSafeEqual(received, expected);
}

function headerString(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | null {
  const value = headers[name];
  return typeof value === 'string' ? value : null;
}

function readRawBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;

    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      chunks.length = 0;
      // Drain the rest without keeping it so the response can still be written.
      req.resume();
      rejectBody(error);
    };

    req.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      size += buffer.length;
      if (size > maxBytes) {
        fail(Object.assign(new Error('payload too large'), { status: 413 }));
        return;
      }
      chunks.push(buffer);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolveBody(Buffer.concat(chunks));
    });
    req.on('error', (error) => {
      if (settled) return;
      settled = true;
      rejectBody(error);
    });
  });
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const raw = await readRawBody(req, MAX_PAGE_BODY_BYTES);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString('utf8'));
  } catch {
    throw Object.assign(new Error('invalid JSON body'), { status: 400 });
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw Object.assign(new Error('JSON body must be an object'), { status: 400 });
  }
  return parsed as Record<string, unknown>;
}

function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const required = ['TEMARI_API_URL', 'TEMARI_API_KEY', 'TEMARI_WEBHOOK_SECRET', 'PORT'] as const;
  const missing = required.filter((name) => !env[name]?.trim());
  if (missing.length > 0) {
    throw new Error(`missing required environment variable(s): ${missing.join(', ')}`);
  }

  const apiUrl = env.TEMARI_API_URL!.trim().replace(/\/+$/, '');
  try {
    const parsed = new URL(apiUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('unsupported protocol');
    }
  } catch {
    throw new Error('TEMARI_API_URL must be an http or https base URL');
  }

  const apiKey = env.TEMARI_API_KEY!.trim();
  if (!apiKey.startsWith('tmr_')) {
    throw new Error('TEMARI_API_KEY must be a tmr_ API key');
  }

  const webhookSecret = env.TEMARI_WEBHOOK_SECRET!.trim();
  if (!webhookSecret.startsWith('whsec_')) {
    throw new Error('TEMARI_WEBHOOK_SECRET must start with whsec_');
  }

  const portText = env.PORT!.trim();
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be a port number between 1 and 65535');
  }

  return { apiUrl, apiKey, webhookSecret, port };
}

async function callTemari(
  config: Config,
  command: string,
  input: unknown,
): Promise<Record<string, unknown>> {
  const response = await fetch(`${config.apiUrl}/v1/commands/${command}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${config.apiKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = null;
  }
  if (!response.ok) {
    const record = typeof body === 'object' && body !== null
      ? body as Record<string, unknown>
      : {};
    const error = typeof record.error === 'string' ? record.error : 'request_failed';
    const reason = typeof record.reason === 'string' ? ` (${record.reason})` : '';
    throw new Error(`${command} failed with HTTP ${response.status}: ${error}${reason}`);
  }
  return typeof body === 'object' && body !== null ? body as Record<string, unknown> : {};
}

function parseAttachments(value: unknown): Attachment[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 10) return null;
  const attachments: Attachment[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return null;
    const record = item as Record<string, unknown>;
    if (typeof record.type !== 'string' || record.type.length === 0) return null;
    if (typeof record.url !== 'string' || record.url.length === 0) return null;
    if (record.text !== undefined && typeof record.text !== 'string') return null;
    attachments.push(
      record.text === undefined
        ? { type: record.type, url: record.url }
        : { type: record.type, url: record.url, text: record.text },
    );
  }
  return attachments;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost']);

function hostnameOf(hostHeader: string): string | null {
  const match = /^([^:]+)(?::\d+)?$/.exec(hostHeader.trim().toLowerCase());
  return match ? match[1]! : null;
}

function refusalStatus(req: IncomingMessage, method: string): number | null {
  // The page on this port has no login and its API calls use the server-side
  // Temari key, so another page must not drive it: only loopback Host, matching
  // Origin and JSON POSTs are accepted.
  const hostHeader = req.headers.host;
  if (typeof hostHeader !== 'string' || !LOOPBACK_HOSTS.has(hostnameOf(hostHeader) ?? '')) {
    return 403;
  }
  const origin = req.headers.origin;
  if (origin !== undefined) {
    if (typeof origin !== 'string') return 403;
    let originHost: string;
    try {
      const originUrl = new URL(origin);
      if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') return 403;
      originHost = originUrl.host.toLowerCase();
    } catch {
      return 403;
    }
    if (originHost !== hostHeader.trim().toLowerCase()) return 403;
  }
  if (method === 'POST') {
    const contentType = req.headers['content-type'];
    const mediaType = typeof contentType === 'string'
      ? contentType.split(';', 1)[0]!.trim().toLowerCase()
      : '';
    if (mediaType !== 'application/json') return 415;
  }
  return null;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  });
  res.end(payload);
}

function errorStatus(error: unknown): number {
  if (typeof error === 'object' && error !== null && 'status' in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === 'number') return status;
  }
  return 502;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'request failed';
}

function clearIdleTimer(state: HostState): void {
  if (state.typing.idleTimer !== null) {
    clearTimeout(state.typing.idleTimer);
    state.typing.idleTimer = null;
  }
}

function clearTyping(state: HostState): void {
  clearIdleTimer(state);
  state.typing.active = false;
  state.typing.lastSentAt = 0;
}

async function stopTyping(config: Config, state: HostState): Promise<void> {
  const wasActive = state.typing.active;
  clearTyping(state);
  if (!wasActive || !state.leadId) return;
  try {
    await callTemari(config, 'message.typing', { lead_id: state.leadId, state: 'stopped' });
  } catch (error) {
    console.error('message.typing stopped failed:', errorMessage(error));
  }
}

function noteTyping(config: Config, state: HostState): void {
  const leadId = state.leadId;
  if (!leadId) return;
  clearIdleTimer(state);
  state.typing.idleTimer = setTimeout(() => {
    state.typing.idleTimer = null;
    void stopTyping(config, state);
  }, TYPING_IDLE_MS);

  const now = Date.now();
  if (now - state.typing.lastSentAt < TYPING_REFRESH_MS) return;
  state.typing.lastSentAt = now;
  state.typing.active = true;
  void callTemari(config, 'message.typing', { lead_id: leadId, state: 'typing' })
    .catch((error) => {
      console.error('message.typing typing failed:', errorMessage(error));
    });
}

async function handleStart(
  config: Config,
  state: HostState,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const body = await readJson(req);
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (!name || !phone || !message) {
    sendJson(res, 400, { error: 'name, phone and a first message are required' });
    return;
  }
  if (state.leadId !== null) {
    sendJson(res, 409, { error: 'a lead is already active; restart the server to start over' });
    return;
  }

  const lead = await callTemari(config, 'lead.ingest', {
    name,
    contacts: [{ kind: 'phone', value: phone }],
    source: 'api',
    ref_source: HOST_REF_SOURCE,
    ref_id: `lead-${randomUUID()}`,
  });
  const leadId = typeof lead.lead_id === 'string' ? lead.lead_id : null;
  if (!leadId) throw new Error('lead.ingest returned no lead_id');

  state.leadId = leadId;
  state.messages.push({ role: 'lead', text: message });
  try {
    await callTemari(config, 'message.receive', {
      lead_id: leadId,
      channel: 'chat',
      body: message,
      ref_source: HOST_REF_SOURCE,
      ref_id: `message-${randomUUID()}`,
    });
  } catch (error) {
    state.leadId = null;
    state.messages = [];
    throw error;
  }
  sendJson(res, 200, { leadId: state.leadId, messages: [...state.messages] });
}

async function handleMessage(
  config: Config,
  state: HostState,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const body = await readJson(req);
  const text = typeof body.message === 'string' ? body.message.trim() : '';
  if (!text) {
    sendJson(res, 400, { error: 'message is required' });
    return;
  }
  const leadId = state.leadId;
  if (!leadId) {
    sendJson(res, 400, { error: 'start a conversation first' });
    return;
  }

  clearTyping(state);
  const entry: ChatMessage = { role: 'lead', text };
  state.messages.push(entry);
  try {
    await callTemari(config, 'message.receive', {
      lead_id: leadId,
      channel: 'chat',
      body: text,
      ref_source: HOST_REF_SOURCE,
      ref_id: `message-${randomUUID()}`,
    });
  } catch (error) {
    const index = state.messages.indexOf(entry);
    if (index !== -1) state.messages.splice(index, 1);
    throw error;
  }
  sendJson(res, 200, { ok: true });
}

async function handleTyping(
  config: Config,
  state: HostState,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const body = await readJson(req);
  if (typeof body.typing !== 'boolean') {
    sendJson(res, 400, { error: 'typing must be a boolean' });
    return;
  }
  if (!state.leadId) {
    sendJson(res, 200, { ok: true });
    return;
  }
  if (body.typing) noteTyping(config, state);
  else await stopTyping(config, state);
  sendJson(res, 200, { ok: true });
}

async function handleWebhook(
  config: Config,
  state: HostState,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  let raw: Buffer;
  try {
    raw = await readRawBody(req, MAX_WEBHOOK_BYTES);
  } catch (error) {
    const status = errorStatus(error) === 413 ? 413 : 400;
    if (status === 413) res.setHeader('connection', 'close');
    sendJson(res, status, { error: 'invalid_body' });
    return;
  }

  if (!verifyWebhookSignature(raw, req.headers, config.webhookSecret)) {
    sendJson(res, 401, { error: 'invalid_signature' });
    return;
  }

  const eventId = headerString(req.headers, 'webhook-id');
  if (!eventId) {
    sendJson(res, 400, { error: 'missing_event_id' });
    return;
  }

  let event: unknown;
  try {
    event = JSON.parse(raw.toString('utf8'));
  } catch {
    sendJson(res, 400, { error: 'invalid_json' });
    return;
  }
  if (typeof event !== 'object' || event === null || Array.isArray(event)) {
    sendJson(res, 400, { error: 'invalid_event' });
    return;
  }

  if (state.seenEventIds.has(eventId)) {
    sendJson(res, 200, { duplicate: true });
    return;
  }

  const record = event as Record<string, unknown>;
  if (record.type !== DELIVERY_EVENT) {
    state.seenEventIds.add(eventId);
    sendJson(res, 200, { ignored: true });
    return;
  }
  const data = record.data;
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    sendJson(res, 400, { error: 'invalid_event_data' });
    return;
  }
  const payload = data as Record<string, unknown>;
  const leadId = payload.lead_id;
  const messageId = payload.message_id;
  const rawBody = payload.body;
  if (
    typeof leadId !== 'string'
    || typeof messageId !== 'string'
    || (rawBody !== undefined && typeof rawBody !== 'string')
  ) {
    sendJson(res, 400, { error: 'invalid_event_data' });
    return;
  }
  const text = rawBody ?? '';
  const attachments = parseAttachments(payload.attachments);
  if (attachments === null || (text.trim().length === 0 && attachments.length === 0)) {
    sendJson(res, 400, { error: 'invalid_event_data' });
    return;
  }
  if (leadId !== state.leadId) {
    state.seenEventIds.add(eventId);
    sendJson(res, 200, { ignored: true });
    return;
  }

  state.seenEventIds.add(eventId);
  state.messages.push({ role: 'assistant', text, attachments });
  sendJson(res, 200, { ok: true });
  // shortcut: the webhook replies before calling message.delivery and only logs a
  // failure; a real host must persist and retry message.delivery.
  void callTemari(config, 'message.delivery', { message_id: messageId, status: 'delivered' })
    .catch((error) => {
      console.error('message.delivery failed:', errorMessage(error));
    });
}

async function handleRequest(
  config: Config,
  state: HostState,
  indexHtml: Buffer,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const method = req.method ?? 'GET';

  if (url.pathname !== '/webhook') {
    const refusal = refusalStatus(req, method);
    if (refusal !== null) {
      sendJson(res, refusal, {
        error: refusal === 415 ? 'unsupported_media_type' : 'forbidden',
      });
      return;
    }
  }

  if (method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-length': indexHtml.length,
      'cache-control': 'no-store',
    });
    res.end(indexHtml);
    return;
  }
  if (method === 'GET' && url.pathname === '/api/state') {
    sendJson(res, 200, { leadId: state.leadId, messages: [...state.messages] });
    return;
  }
  if (method === 'POST' && url.pathname === '/api/start') {
    await handleStart(config, state, req, res);
    return;
  }
  if (method === 'POST' && url.pathname === '/api/message') {
    await handleMessage(config, state, req, res);
    return;
  }
  if (method === 'POST' && url.pathname === '/api/typing') {
    await handleTyping(config, state, req, res);
    return;
  }
  if (method === 'POST' && url.pathname === '/webhook') {
    await handleWebhook(config, state, req, res);
    return;
  }
  sendJson(res, 404, { error: 'not_found' });
}

export function createHostHandler(config: Config, state: HostState, indexHtml: Buffer) {
  return (req: IncomingMessage, res: ServerResponse): void => {
    void handleRequest(config, state, indexHtml, req, res).catch((error) => {
      const status = errorStatus(error);
      if (status === 502) console.error('request failed:', errorMessage(error));
      if (!res.headersSent) sendJson(res, status, { error: errorMessage(error) });
      else if (!res.writableEnded) res.end();
    });
  };
}

async function main(): Promise<void> {
  let config: Config;
  try {
    config = readConfig();
  } catch (error) {
    console.error(`example host: ${errorMessage(error)}`);
    process.exit(1);
  }

  let indexHtml: Buffer;
  try {
    indexHtml = await readFile(new URL('./index.html', import.meta.url));
  } catch (error) {
    console.error(`example host: cannot read index.html: ${errorMessage(error)}`);
    process.exit(1);
  }

  const state = createHostState();

  const server = createServer(createHostHandler(config, state, indexHtml));
  server.on('error', (error) => {
    console.error(`example host: ${error.message}`);
    process.exit(1);
  });
  server.listen(config.port, '127.0.0.1', () => {
    console.log(`Example host listening on http://127.0.0.1:${config.port}`);
    console.log(`Temari API: ${config.apiUrl}`);
    console.log(`Webhook URL: http://127.0.0.1:${config.port}/webhook`);
  });
}

const isMain = process.argv[1] !== undefined
  && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  void main();
}
