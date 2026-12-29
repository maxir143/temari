import { createAnthropic } from '@ai-sdk/anthropic';
import { createOpenAI } from '@ai-sdk/openai';
import { loadModelSlot, type Db, type SecretKey } from '@temari/core';
import { type ModelSlot, type SecretProvider } from '@temari/contracts';
import type { Experimental_DecisionModel, LanguageModel, TranscriptionModel } from 'ai';

export type AccountModel = {
  model: LanguageModel;
  modelId: string;
  slot: ModelSlot;
  provider: SecretProvider;
  decisionModel?: Experimental_DecisionModel;
  /** The chat model itself, for the lead's-yes check, only when there is no decision model. */
  consentModel?: LanguageModel;
  /** The transcripts slot's model: an OpenAI-style transcription model, null for anthropic. */
  transcription?: TranscriptionModel;
};

type Factory = (apiKey: string, baseUrl?: string) => (modelId: string) => LanguageModel;

/**
 * One entry per registered provider. A new provider is a package plus one entry here;
 * shortcut: the registry grows by hand, move to discovery when a third provider lands.
 */
const factories: Record<SecretProvider, Factory> = {
  openai: (apiKey, baseUrl) => {
    const provider = createOpenAI({ apiKey, ...(baseUrl ? { baseURL: baseUrl } : {}) });
    return (modelId) => provider(modelId);
  },
  anthropic: (apiKey) => {
    const provider = createAnthropic({ apiKey });
    return (modelId) => provider(modelId);
  },
  // An OpenAI-compatible endpoint speaks chat completions and needs its own base URL.
  openai_compatible: (apiKey, baseUrl) => {
    const provider = createOpenAI({ apiKey, baseURL: baseUrl });
    return (modelId) => provider.chat(modelId);
  },
};

export type AssistantModelConfig = {
  db: Db;
  secretsKey: SecretKey;
};

/** Resolve the account's slot per run: slots can bind different secrets, providers and models. */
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
    if (resolved.provider === 'openai_compatible' && !resolved.baseUrl) {
      console.log(JSON.stringify({ event: 'assistant_slot_unavailable', reason: 'missing_base_url' }));
      return null;
    }

    const factory = factories[resolved.provider];
    if (!factory) return null;
    const decisionModel = resolved.provider === 'openai' && !resolved.baseUrl
      ? createOpenAI({ apiKey: resolved.apiKey }).decisionModel('gpt-6-luna')
      : undefined;
    const model = factory(resolved.apiKey, resolved.baseUrl)(resolved.modelId);
    // A chat provider's transcription model is the transcripts slot's own model, never the chat model.
    const transcription = resolved.slot === 'transcripts' && resolved.provider !== 'anthropic'
      ? createOpenAI({
        apiKey: resolved.apiKey,
        ...(resolved.baseUrl ? { baseURL: resolved.baseUrl } : {}),
      }).transcription(resolved.modelId)
      : undefined;
    return {
      model,
      modelId: resolved.modelId,
      slot: resolved.slot,
      provider: resolved.provider,
      ...(decisionModel === undefined ? { consentModel: model } : { decisionModel }),
      ...(transcription === undefined ? {} : { transcription }),
    };
  };
}
