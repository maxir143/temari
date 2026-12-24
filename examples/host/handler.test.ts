import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, request, type Server } from 'node:http';
import test from 'node:test';
import { createHostHandler, createHostState, type Config } from './server.ts';

const secret = `whsec_${Buffer.alloc(32, 7).toString('base64')}`;
const apiKey = 'tmr_test_key';

function sign(id: string, timestamp: number, body: string, signingSecret = secret): string {
  const key = Buffer.from(signingSecret.replace(/^whsec_/, ''), 'base64');
  const digest = createHmac('sha256', key)
    .update(`${id}.${timestamp}.${body}`)
    .digest('base64');
  return `v1,${digest}`;
}

type Reply = { status: number; body: string };

function call(
  port: number,
  options: {
    method?: string;
    path?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {},
): Promise<Reply> {
  return new Promise((resolveCall, rejectCall) => {
    const req = request({
      host: '127.0.0.1',
      port,
      method: options.method ?? 'GET',
      path: options.path ?? '/',
      headers: options.headers,
      agent: false,
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      res.on('end', () => {
        resolveCall({
          status: res.statusCode ?? 0,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    req.on('error', rejectCall);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  return (server.address() as { port: number }).port;
}

function close(server: Server): Promise<void> {
  return new Promise((resolveClose, rejectClose) => {
    server.close((error) => (error ? rejectClose(error) : resolveClose()));
    server.closeIdleConnections();
  });
}

async function startHost(apiUrl: string, state = createHostState()) {
  const indexHtml = await readFile(new URL('./index.html', import.meta.url));
  const config: Config = {
    apiUrl,
    apiKey,
    webhookSecret: secret,
    port: 0,
  };
  const server = createServer(createHostHandler(config, state, indexHtml));
  return { server, port: await listen(server), state };
}

async function startFakeApi() {
  const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      let body: Record<string, unknown> = {};
      try {
        body = text ? JSON.parse(text) as Record<string, unknown> : {};
      } catch {
        body = {};
      }
      calls.push({ path: req.url ?? '', body });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
  });
  const port = await listen(server);
  return { server, calls, url: `http://127.0.0.1:${port}` };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition');
    await new Promise((resolveWait) => setTimeout(resolveWait, 10));
  }
}

function deliveryEvent(
  eventId: string,
  data: Record<string, unknown>,
  timestamp = Math.floor(Date.now() / 1000),
): { body: string; headers: Record<string, string> } {
  const body = JSON.stringify({
    specversion: '1.0',
    id: eventId,
    type: 'temari.message.delivery_requested.v1',
    time: new Date(timestamp * 1000).toISOString(),
    data,
  });
  return {
    body,
    headers: {
      'content-type': 'application/json',
      'webhook-id': eventId,
      'webhook-timestamp': String(timestamp),
      'webhook-signature': sign(eventId, timestamp, body),
    },
  };
}

test('refuses a bad Host, a foreign Origin and a non-JSON POST, and accepts a good request', async (t) => {
  const api = await startFakeApi();
  const host = await startHost(api.url);
  t.after(async () => {
    await close(host.server);
    await close(api.server);
  });

  const badHost = await call(host.port, {
    path: '/api/state',
    headers: { host: 'evil.example' },
  });
  assert.equal(badHost.status, 403);

  const lookalikeHost = await call(host.port, {
    path: '/api/state',
    headers: { host: `127.0.0.1.evil.example:${host.port}` },
  });
  assert.equal(lookalikeHost.status, 403);

  const foreignOrigin = await call(host.port, {
    path: '/api/state',
    headers: { host: `127.0.0.1:${host.port}`, origin: 'http://evil.example' },
  });
  assert.equal(foreignOrigin.status, 403);

  const otherPortOrigin = await call(host.port, {
    path: '/api/state',
    headers: { host: `127.0.0.1:${host.port}`, origin: `http://127.0.0.1:${host.port + 1}` },
  });
  assert.equal(otherPortOrigin.status, 403);

  const wrongContentType = await call(host.port, {
    method: 'POST',
    path: '/api/typing',
    headers: { host: `localhost:${host.port}`, 'content-type': 'text/plain' },
    body: JSON.stringify({ typing: false }),
  });
  assert.equal(wrongContentType.status, 415);

  const goodPage = await call(host.port, {
    path: '/',
    headers: { host: `localhost:${host.port}`, origin: `http://localhost:${host.port}` },
  });
  assert.equal(goodPage.status, 200);

  const goodState = await call(host.port, {
    path: '/api/state',
    headers: { host: `127.0.0.1:${host.port}`, origin: `http://127.0.0.1:${host.port}` },
  });
  assert.equal(goodState.status, 200);

  const goodPost = await call(host.port, {
    method: 'POST',
    path: '/api/typing',
    headers: {
      host: `localhost:${host.port}`,
      'content-type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify({ typing: false }),
  });
  assert.equal(goodPost.status, 200);
});

test('accepts a delivery with media and no text, shows its attachments and reports delivery', async (t) => {
  const api = await startFakeApi();
  const state = createHostState();
  const leadId = randomUUID();
  const messageId = randomUUID();
  state.leadId = leadId;
  const host = await startHost(api.url, state);
  t.after(async () => {
    await close(host.server);
    await close(api.server);
  });

  const attachments = [
    { type: 'image', url: 'https://example.test/photo.jpg', text: 'Front photo' },
    { type: 'video', url: 'https://example.test/tour.mp4' },
    { type: 'file', url: 'javascript:alert(1)', text: 'Unsafe link' },
  ];
  const eventId = `evt_${randomUUID()}`;
  const mediaOnly = deliveryEvent(eventId, {
    lead_id: leadId,
    message_id: messageId,
    channel: 'chat',
    attachments,
  });
  const delivered = await call(host.port, {
    method: 'POST',
    path: '/webhook',
    headers: mediaOnly.headers,
    body: mediaOnly.body,
  });
  assert.equal(delivered.status, 200);

  const stateReply = await call(host.port, { path: '/api/state' });
  assert.equal(stateReply.status, 200);
  const current = JSON.parse(stateReply.body) as {
    messages: Array<{ role: string; text: string; attachments?: unknown[] }>;
  };
  const reply = current.messages.find((message) => message.role === 'assistant');
  assert.ok(reply);
  assert.equal(reply.text, '');
  assert.deepEqual(reply.attachments, attachments);

  await waitFor(() => api.calls.length >= 1);
  assert.equal(api.calls[0]!.path, '/v1/commands/message.delivery');
  assert.deepEqual(api.calls[0]!.body, { message_id: messageId, status: 'delivered' });

  const emptyBodyEvent = deliveryEvent(`evt_${randomUUID()}`, {
    lead_id: leadId,
    message_id: randomUUID(),
    channel: 'chat',
    body: '',
    attachments: [{ type: 'audio', url: 'https://example.test/note.mp3' }],
  });
  const accepted = await call(host.port, {
    method: 'POST',
    path: '/webhook',
    headers: emptyBodyEvent.headers,
    body: emptyBodyEvent.body,
  });
  assert.equal(accepted.status, 200);
  await waitFor(() => api.calls.length >= 2);
  await new Promise((resolveWait) => setTimeout(resolveWait, 25));
});

test('refused event data is not marked seen, so the same event id can be retried', async (t) => {
  const api = await startFakeApi();
  const state = createHostState();
  const leadId = randomUUID();
  const messageId = randomUUID();
  state.leadId = leadId;
  const host = await startHost(api.url, state);
  t.after(async () => {
    await close(host.server);
    await close(api.server);
  });

  const eventId = `evt_${randomUUID()}`;
  const invalid = deliveryEvent(eventId, {
    lead_id: leadId,
    message_id: messageId,
    channel: 'chat',
  });
  const refused = await call(host.port, {
    method: 'POST',
    path: '/webhook',
    headers: invalid.headers,
    body: invalid.body,
  });
  assert.equal(refused.status, 400);

  const retry = deliveryEvent(eventId, {
    lead_id: leadId,
    message_id: messageId,
    channel: 'chat',
    attachments: [{ type: 'image', url: 'https://example.test/retry.jpg' }],
  });
  const accepted = await call(host.port, {
    method: 'POST',
    path: '/webhook',
    headers: retry.headers,
    body: retry.body,
  });
  assert.equal(accepted.status, 200);
  await waitFor(() => api.calls.length >= 1);
  await new Promise((resolveWait) => setTimeout(resolveWait, 50));
});

test('sends a message without stopping typing first, then reports typing again at once', async (t) => {
  const api = await startFakeApi();
  const state = createHostState();
  state.leadId = randomUUID();
  const host = await startHost(api.url, state);
  t.after(async () => {
    await close(host.server);
    await close(api.server);
  });
  const post = (path: string, body: Record<string, unknown>) =>
    call(host.port, {
      method: 'POST',
      path,
      headers: {
        host: `127.0.0.1:${host.port}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  const typingCalls = () => api.calls.filter((entry) =>
    entry.path === '/v1/commands/message.typing');

  const typing = await post('/api/typing', { typing: true });
  assert.equal(typing.status, 200);
  await waitFor(() => typingCalls().length >= 1);

  const message = await post('/api/message', { message: 'Hola' });
  assert.equal(message.status, 200);
  assert.deepEqual(api.calls.map((entry) => entry.path), [
    '/v1/commands/message.typing',
    '/v1/commands/message.receive',
  ]);

  const typingAgain = await post('/api/typing', { typing: true });
  assert.equal(typingAgain.status, 200);
  await waitFor(() => typingCalls().length >= 2);
  assert.deepEqual(typingCalls().map((entry) => entry.body.state), ['typing', 'typing']);
  for (const entry of typingCalls()) {
    assert.equal(entry.body.lead_id, state.leadId);
  }
});

test('an emptied box stops typing and typing again sends at once', async (t) => {
  const api = await startFakeApi();
  const state = createHostState();
  state.leadId = randomUUID();
  const host = await startHost(api.url, state);
  t.after(async () => {
    await close(host.server);
    await close(api.server);
  });
  const post = (path: string, body: Record<string, unknown>) =>
    call(host.port, {
      method: 'POST',
      path,
      headers: {
        host: `127.0.0.1:${host.port}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  const typingCalls = () => api.calls.filter((entry) =>
    entry.path === '/v1/commands/message.typing');

  const typing = await post('/api/typing', { typing: true });
  assert.equal(typing.status, 200);
  await waitFor(() => typingCalls().length >= 1);

  const stop = await post('/api/typing', { typing: false });
  assert.equal(stop.status, 200);
  assert.equal(typingCalls().length, 2);

  const typingAgain = await post('/api/typing', { typing: true });
  assert.equal(typingAgain.status, 200);
  await waitFor(() => typingCalls().length >= 3);
  const states = typingCalls()
    .slice(0, 3)
    .map((entry) => entry.body.state);
  assert.deepEqual(states, ['typing', 'stopped', 'typing']);
  for (const entry of typingCalls()) {
    assert.equal(entry.body.lead_id, state.leadId);
  }
});
