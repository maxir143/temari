import { createOpenAI } from '@ai-sdk/openai';
import { loadModelSlot, type Db, type SecretKey } from '@temari/core';
import { type ModelSlot, type SecretProvider } from '@temari/contracts';
import type { LanguageModel } from 'ai';

export type AccountModel = {
  model: LanguageModel;
  modelId: string;
  slot: ModelSlot;
  provider: SecretProvider;
};

type Factory = (apiKey: string, baseUrl?: string) => (modelId: string) => LanguageModel;

/** Add a provider here when it is wired and eval'd; unknown providers never get a key. */
const factories: Record<SecretProvider, Factory> = {
  openai: (apiKey, baseUrl) => createOpenAI({
    apiKey,
    ...(baseUrl ? { baseURL: baseUrl } : {}),
  }),
};

export type AssistantModelConfig = {
  db: Db;
  baseUrl?: string;
  secretsKey: SecretKey;
};

/** Resolve the account's slot per run: a key can back several slots, and slots can use different providers. */
export function createAssistantModelResolver(config: AssistantModelConfig) {
  return async (accountId: string, slot: ModelSlot): Promise<AccountModel | null> => {
    let resolved;
    try {
      resolved = await loadModelSlot(config.db, accountId, slot, config.secretsKey);
    } catch {
      // A bad SECRETS_KEY must not fall back to another key or echo decrypt errors.
      console.log(JSON.stringify({ event: 'assistant_slot_unavailable' }));
      return null;
    }
    if (!resolved) return null;

    const factory = factories[resolved.provider];
    if (!factory) return null;
    return {
      model: factory(resolved.apiKey, config.baseUrl)(resolved.modelId),
      modelId: resolved.modelId,
      slot: resolved.slot,
      provider: resolved.provider,
    };
  };
}
