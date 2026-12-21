import { createServer, type Server } from 'node:http';
import { log } from '@temari/core/telemetry';

export function startHealthServer(port: number, check: () => Promise<boolean>): Server {
  const server = createServer(async (req, res) => {
    const respond = (status: number, body: object) => {
      res.writeHead(status, {
        'Cache-Control': 'no-store',
        'Content-Type': 'application/json',
      });
      res.end(JSON.stringify(body));
    };

    if (req.method !== 'GET' || req.url !== '/health') {
      respond(404, { error: 'not_found' });
      return;
    }

    let ok = false;
    try {
      ok = await check();
    } catch {
      // A thrown check and a failed check answer the same: no details leave the process.
    }
    if (ok) {
      respond(200, { ok: true });
      return;
    }
    log('error', 'health.check_failed');
    respond(503, { ok: false });
  });

  server.listen(port);
  return server;
}
