import { createOpenAI } from '@ai-sdk/openai';
import { loadAssistantApiKey, type Db, type SecretKey } from '@temari/core';
import type { LanguageModel } from 'ai';

export type AccountModel = { model: LanguageModel; modelId: string };

export type AssistantModelConfig = {
  db: Db;
  modelId: string;
  baseUrl?: string;
  secretsKey: SecretKey;
};

/** One provider instance per account: a key belongs to one tenant and rotates without a restart. */
export function createAssistantModelResolver(config: AssistantModelConfig) {
  return async (accountId: string): Promise<AccountModel | null> => {
    let apiKey: string | null;
    try {
      apiKey = await loadAssistantApiKey(config.db, accountId, config.secretsKey);
    } catch {
      // A bad SECRETS_KEY must not fall back to another key or echo decrypt errors.
      console.log(JSON.stringify({ event: 'assistant_key_unavailable' }));
      return null;
    }
    if (!apiKey) return null;

    const provider = createOpenAI({
      apiKey,
      ...(config.baseUrl ? { baseURL: config.baseUrl } : {}),
    });
    return { model: provider(config.modelId), modelId: config.modelId };
  };
}
