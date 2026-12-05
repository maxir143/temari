import type { CommandName } from '@temari/contracts';
import { createDefaultHandlers, decodeSecretsKey, type Handler } from '@temari/core';

/** Tests that change SIGNUP_ALLOWLIST mid-process need handlers built from the current env. */
export function liveTestHandlers(secretsKey = process.env.SECRETS_KEY) {
  const key = decodeSecretsKey(secretsKey);
  return new Proxy({} as Partial<Record<CommandName, Handler>>, {
    get: (_target, name) => createDefaultHandlers({
      secretsKey: key,
      signupAllowlist: process.env.SIGNUP_ALLOWLIST,
      allowPrivateWebhook: process.env.WEBHOOK_ALLOW_PRIVATE === '1',
    })[name as CommandName],
  });
}
