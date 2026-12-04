import { commands, queries } from '@temari/contracts';
import type { Db } from '@temari/core';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.ts';

const panelOrigin = 'http://localhost:8080';
const landingOrigin = 'http://localhost:8081';
const foreignOrigin = 'https://evil.example';
// OPTIONS is answered by the CORS middleware before any route reaches the db.
const app = createApp({ db: {} as Db, web: { origins: [panelOrigin] } });

const routes = [
  ...Object.keys(commands).map((name) => `/v1/commands/${name}`),
  ...Object.keys(queries).map((name) => `/v1/queries/${name}`),
];

function preflight(path: string, origin: string) {
  return app.request(path, {
    method: 'OPTIONS',
    headers: {
      Origin: origin,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'Content-Type',
    },
  });
}

describe('CORS split', () => {
  it('lets any origin post waitlist.join with a wildcard and no credentials', async () => {
    for (const origin of [landingOrigin, foreignOrigin]) {
      const res = await preflight('/v1/commands/waitlist.join', origin);
      expect(res.headers.get('Access-Control-Allow-Origin'), origin).toBe('*');
      expect(res.headers.get('Access-Control-Allow-Credentials'), origin).toBeNull();
      expect(res.headers.get('Access-Control-Allow-Methods'), origin).toContain('POST');
    }
  });

  it('allows panel origins with credentials and no other origin on every other route', async () => {
    for (const path of routes.filter((route) => route !== '/v1/commands/waitlist.join')) {
      const allowed = await preflight(path, panelOrigin);
      expect(allowed.headers.get('Access-Control-Allow-Origin'), path).toBe(panelOrigin);
      expect(allowed.headers.get('Access-Control-Allow-Credentials'), path).toBe('true');

      for (const origin of [landingOrigin, foreignOrigin]) {
        const rejected = await preflight(path, origin);
        expect(rejected.headers.get('Access-Control-Allow-Origin'), `${path} ${origin}`).toBeNull();
        expect(rejected.headers.get('Access-Control-Allow-Credentials'), `${path} ${origin}`).toBeNull();
      }
    }
  });
});
