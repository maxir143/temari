// Minimal OpenAI-compatible chat completions stub for the e2e stack.
//
// Why: the worker resolves the account's model slot per run and the e2e compose
// project has no model provider (no hosted key by design). Walk 8 and 9 need the
// real assistant run to produce a reply, so a helper container on the compose
// network answers the one call the worker makes. The prompt, tools and session
// are the real ones; only the completion is canned (same approach as CI evals).
import { createServer } from 'node:http';

const port = Number(process.env.STUB_PORT ?? 4599);
const reply = process.env.STUB_REPLY ?? 'Gracias por escribir, ¿en qué puedo ayudarte?';

const server = createServer((request, response) => {
  let body = '';
  request.on('data', (chunk) => {
    body += chunk;
  });
  request.on('end', () => {
    if (request.method === 'GET') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true, reply }));
      return;
    }
    if (!request.url?.includes('/chat/completions')) {
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end('{}');
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({
      id: `chatcmpl-e2e-${Date.now()}`,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: 'e2e-stub',
      choices: [{
        index: 0,
        message: { role: 'assistant', content: reply },
        finish_reason: 'stop',
      }],
      usage: { prompt_tokens: 32, completion_tokens: 12, total_tokens: 44 },
    }));
  });
});

server.listen(port, '0.0.0.0', () => {
  console.log(`model stub listening on ${port}: ${reply}`);
});
