import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

// Dev-only OpenAI Responses API stand-in for scripts/smoke.sh. Stdlib only.
// Every call asks for one send_reply; no prompts or replies are retained.
const port = Number(process.env.PORT ?? 3000);
const reply = 'Hola, soy el asistente virtual de la inmobiliaria. ¿Qué zona buscas?';
let count = 0;

const server = createServer((req, res) => {
  const path = new URL(req.url ?? '/', 'http://localhost').pathname;

  if (req.method === 'GET' && path === '/count') {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(String(count));
    return;
  }

  if (req.method === 'POST' && path === '/v1/responses') {
    req.on('data', () => {});
    req.on('end', () => {
      count += 1;
      const id = randomBytes(8).toString('hex');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        id: `resp_${id}`,
        object: 'response',
        created_at: Math.floor(Date.now() / 1000),
        status: 'completed',
        model: 'smoke-model',
        output: [{
          type: 'function_call',
          id: `fc_${id}`,
          call_id: `call_${id}`,
          name: 'send_reply',
          arguments: JSON.stringify({ text: reply }),
          status: 'completed',
        }],
        usage: { input_tokens: 12, output_tokens: 24, total_tokens: 36 },
      }));
    });
    return;
  }

  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: 'not_found' }));
});

server.listen(port, () => {
  console.log(`fake-openai listening on ${port}`);
});
