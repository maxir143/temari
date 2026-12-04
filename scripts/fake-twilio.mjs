import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

// Dev-only Twilio Messages endpoint for scripts/smoke.sh. Stdlib only.
const port = Number(process.env.PORT ?? 3000);
const requests = [];

const server = createServer((req, res) => {
  const path = new URL(req.url ?? '/', 'http://localhost').pathname;

  if (req.method === 'GET' && path === '/requests') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(requests));
    return;
  }

  if (req.method === 'POST' && /^\/2010-04-01\/Accounts\/[^/]+\/Messages\.json$/.test(path)) {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      // Keep only form fields: no auth header, token or secret is ever retained.
      const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
      const body = Object.fromEntries(
        [...form].filter(([name]) => !/auth|token|secret|password/i.test(name)),
      );
      requests.push({
        method: 'POST',
        path: '/2010-04-01/Accounts/<AC>/Messages.json',
        body,
      });
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ sid: `SM${randomBytes(16).toString('hex')}` }));
    });
    return;
  }

  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: 'not_found' }));
});

server.listen(port, () => {
  console.log(`fake-twilio listening on ${port}`);
});
