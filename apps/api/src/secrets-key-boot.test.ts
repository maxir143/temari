import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const cwd = fileURLToPath(new URL('..', import.meta.url));
const databaseUrl = 'postgres://temari:temari@127.0.0.1:5432/temari';

function boot(secretsKey: string | undefined, secretsKeyPrevious?: string) {
  const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: databaseUrl };
  if (secretsKey === undefined) delete env.SECRETS_KEY;
  else env.SECRETS_KEY = secretsKey;
  if (secretsKeyPrevious === undefined) delete env.SECRETS_KEY_PREVIOUS;
  else env.SECRETS_KEY_PREVIOUS = secretsKeyPrevious;
  return spawnSync(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
    cwd, env, encoding: 'utf8', timeout: 55_000,
  });
}

describe('API boot secret', () => {
  it('exits with a clear message when SECRETS_KEY is missing', () => {
    const result = boot(undefined);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain('SECRETS_KEY is required for webhook.create');
  }, 60_000);

  it('exits with a clear message when SECRETS_KEY is not 32 bytes', () => {
    const result = boot('not-a-valid-key');
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain('SECRETS_KEY must decode to 32 bytes');
  }, 60_000);

  it('exits with a clear message when SECRETS_KEY_PREVIOUS is not 32 bytes', () => {
    const result = boot(randomBytes(32).toString('base64'), randomBytes(16).toString('base64'));
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain('SECRETS_KEY_PREVIOUS must decode to 32 bytes');
  }, 60_000);
});
