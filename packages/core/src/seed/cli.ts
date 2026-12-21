import { SecretProvider } from '@temari/contracts';
import { z } from 'zod';
import { createDb } from '../db/client.ts';
import { decodeSecretsKeys } from '../secrets.ts';
import type { SeedModel } from './factories.ts';
import { scenarios, seedScenario } from './scenarios.ts';

const names = Object.keys(scenarios);
const name = process.argv[2];

if (!name || !names.includes(name)) {
  const out = name ? console.error : console.log;
  if (name) out(`unknown scenario: ${name}`);
  out(`scenarios:\n${names.map((n) => `  ${n}`).join('\n')}`);
  process.exit(name ? 1 : 0);
}

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}

const seed = process.env.SEED ? Number(process.env.SEED) : undefined;
if (seed !== undefined && !Number.isInteger(seed)) {
  console.error('SEED must be an integer');
  process.exit(1);
}

const rawEmail = process.env.SEED_EMAIL?.trim();
let email: string | undefined;
if (rawEmail) {
  const parsed = z.email().safeParse(rawEmail);
  if (!parsed.success) {
    console.error('SEED_EMAIL must be a valid email');
    process.exit(1);
  }
  email = parsed.data;
}

const provider = process.env.LLM_PROVIDER?.trim() ?? '';
const apiKey = process.env.LLM_APIKEY?.trim() ?? '';
const modelId = process.env.LLM_MODEL?.trim() ?? '';
const baseUrl = process.env.LLM_BASE_URL?.trim() || undefined;
let model: SeedModel | undefined;
let secretsKey: ReturnType<typeof decodeSecretsKeys> | undefined;

if (!provider && !apiKey && !modelId) {
  console.error('model: skipped (LLM_PROVIDER/LLM_APIKEY/LLM_MODEL not set)');
} else {
  const missing = [
    !provider && 'LLM_PROVIDER',
    !apiKey && 'LLM_APIKEY',
    !modelId && 'LLM_MODEL',
  ].filter(Boolean);
  if (missing.length > 0) {
    console.error(`missing required env: ${missing.join(', ')}`);
    process.exit(1);
  }
  const parsedProvider = SecretProvider.safeParse(provider);
  if (!parsedProvider.success) {
    console.error(`LLM_PROVIDER must be one of: ${SecretProvider.options.join(', ')}`);
    process.exit(1);
  }
  if (parsedProvider.data === 'openai_compatible' && !baseUrl) {
    console.error('LLM_BASE_URL is required when LLM_PROVIDER is openai_compatible');
    process.exit(1);
  }
  try {
    secretsKey = decodeSecretsKeys(process.env.SECRETS_KEY, process.env.SECRETS_KEY_PREVIOUS);
  } catch (error) {
    console.error(`LLM_* is set but SECRETS_KEY is missing or invalid: ${(error as Error).message}`);
    process.exit(1);
  }
  model = { provider: parsedProvider.data, apiKey, modelId, ...(baseUrl ? { baseUrl } : {}) };
}

try {
  const handle = await seedScenario(createDb(url), name, {
    seed,
    ...(email ? { email } : {}),
    ...(model ? { model, secretsKey } : {}),
  });
  if (model) console.error(`model: chat = ${model.provider} ${model.modelId}`);
  const { apiKey, ...account } = handle.account;
  console.log(JSON.stringify({ ...handle, account }, null, 2));
  console.log(`account: ${handle.account.email}`);
  console.log(`api_key: ${apiKey}`);
  process.exit(0);
} catch (error) {
  console.error(error);
  process.exit(1);
}
