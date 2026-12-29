import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadModelSlot } from '@temari/core';
import { createAssistantModelResolver } from './model.ts';

vi.mock('@temari/core', () => ({ loadModelSlot: vi.fn() }));

const resolve = createAssistantModelResolver({
  db: {} as never,
  secretsKey: 'test-key' as never,
});

function slot(provider: string, baseUrl?: string) {
  vi.mocked(loadModelSlot).mockResolvedValue({
    provider,
    apiKey: 'test-api-key',
    modelId: 'test-model',
    slot: 'chat',
    ...(baseUrl === undefined ? {} : { baseUrl }),
  } as never);
}

describe('createAssistantModelResolver', () => {
  it('gives a transcription model on the transcripts slot, never the chat model', async () => {
    vi.mocked(loadModelSlot).mockResolvedValue({
      provider: 'openai', apiKey: 'test-api-key', modelId: 'gpt-transcribe', slot: 'transcripts',
    } as never);
    const account = await resolve('account', 'transcripts');
    expect(account?.transcription).toMatchObject({ modelId: 'gpt-transcribe' });
  });

  it('gives no transcription model for anthropic', async () => {
    vi.mocked(loadModelSlot).mockResolvedValue({
      provider: 'anthropic', apiKey: 'test-api-key', modelId: 'claude-x', slot: 'transcripts',
    } as never);
    const account = await resolve('account', 'transcripts');
    expect(account?.transcription).toBeUndefined();
  });

  beforeEach(() => {
    vi.mocked(loadModelSlot).mockReset();
  });

  it('gives the chat model for consent when the provider is anthropic', async () => {
    slot('anthropic');
    const account = await resolve('account', 'chat');
    expect(account?.decisionModel).toBeUndefined();
    expect(account?.consentModel).toBe(account?.model);
  });

  it('gives the chat model for consent when OpenAI has a base URL', async () => {
    slot('openai', 'https://llm.example.test/v1');
    const account = await resolve('account', 'chat');
    expect(account?.decisionModel).toBeUndefined();
    expect(account?.consentModel).toBe(account?.model);
  });

  it('gives the chat model for consent when the provider is openai_compatible', async () => {
    slot('openai_compatible', 'https://llm.example.test/v1');
    const account = await resolve('account', 'chat');
    expect(account?.decisionModel).toBeUndefined();
    expect(account?.consentModel).toBe(account?.model);
  });

  it('uses the decision model and no consent model for plain OpenAI', async () => {
    slot('openai');
    const account = await resolve('account', 'chat');
    expect(account?.decisionModel).toBeDefined();
    expect(account?.consentModel).toBeUndefined();
  });
});
