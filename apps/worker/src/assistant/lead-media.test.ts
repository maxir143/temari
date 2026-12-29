import { CommandError, executeCommand, loadWebhookSigningSecrets, readConnectionCredential, type CommandContext, type Db } from '@temari/core';
import { MockLanguageModelV4, MockTranscriptionModelV4 } from 'ai/test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { leadWords, readLeadMedia, type LeadMediaDeps, type LeadMessageLike } from './lead-media.ts';

vi.mock('@temari/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@temari/core')>();
  return {
    ...actual,
    executeCommand: vi.fn(),
    loadWebhookSigningSecrets: vi.fn(),
    readConnectionCredential: vi.fn(),
  };
});

const ACCOUNT = '018f0000-0000-7000-8000-00000000000a';
const CTX: CommandContext = {
  accountId: ACCOUNT,
  actor: { type: 'assistant', id: 'assistant' },
  scopes: ['leads:write'],
  correlationId: 'corr',
};
const AUDIO_URL = 'https://files.example.com/voice.ogg?token=abc';
const PHOTO_URL = 'https://files.example.com/house.jpg';
const GOOD_SECRET = 'whsec_Zmlyc3Qta2V5';

function textStep(text: string) {
  return {
    content: [{ type: 'text' as const, text }],
    finishReason: { unified: 'stop' as const, raw: 'stop' },
    usage: {
      inputTokens: { total: 12, noCache: 12, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 5, text: 5, reasoning: 0 },
    },
    warnings: [],
  };
}

function transcriptionModel(text: string) {
  return new MockTranscriptionModelV4({
    modelId: 'gpt-transcribe',
    doGenerate: async () => ({
      text,
      segments: [],
      warnings: [],
      response: { timestamp: new Date(), modelId: 'gpt-transcribe', headers: {} },
    }) as never,
  });
}

function visionModel(text: string) {
  return new MockLanguageModelV4({ doGenerate: async () => textStep(text) as never });
}

let fetched: Array<{ url: string; headers: Record<string, string> }>;
let fetchImpl: typeof fetch;
let failFetch: boolean;

function message(id: string, direction: 'inbound' | 'outbound', attachments: LeadMessageLike['attachments'] = [], body = '') {
  return { id, direction, body, attachments };
}

function deps(overrides: Partial<LeadMediaDeps> = {}): LeadMediaDeps {
  return {
    policy: { allowedDomains: [], httpsOnly: false },
    secretsKey: 'test-key' as never,
    modelFor: async (_account, slot) => (slot === 'transcripts'
      ? { model: visionModel('unused'), transcription: transcriptionModel('hola, el lunes a las cinco') }
      : { model: visionModel('Fachada de una casa blanca.') }),
    fetchImpl,
    now: () => 1_700_000_000_000,
    ...overrides,
  };
}

function run(messages: LeadMessageLike[], extra: { reload?: () => Promise<readonly LeadMessageLike[]> } = {}) {
  const recordTokens = vi.fn(async () => undefined);
  return {
    recordTokens,
    input: {
      db: {} as Db,
      accountId: ACCOUNT,
      ctx: CTX,
      messages,
      language: 'es' as const,
      reload: extra.reload ?? (async () => messages),
      recordTokens,
    },
  };
}

beforeEach(() => {
  fetched = [];
  failFetch = false;
  fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    fetched.push({ url: String(url), headers: init?.headers as Record<string, string> });
    if (failFetch) return new Response('gone', { status: 404 });
    const type = String(url).endsWith('.jpg') ? 'image/jpeg' : 'audio/ogg';
    return new Response(Buffer.from([1, 2, 3]), { headers: { 'content-type': type } });
  }) as typeof fetch;
  vi.mocked(executeCommand).mockReset().mockResolvedValue({ message_id: 'm' } as never);
  vi.mocked(loadWebhookSigningSecrets).mockReset().mockResolvedValue(['c1', 'c2', 'c3']);
  vi.mocked(readConnectionCredential).mockReset().mockImplementation((ciphertext: string) => {
    if (ciphertext === 'c2') throw new Error('cannot decrypt');
    return ciphertext === 'c1' ? GOOD_SECRET : 'plain-not-a-webhook-secret';
  });
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

describe('leadWords', () => {
  it('adds the transcript of an inbound voice note to the body', () => {
    expect(leadWords(message('a', 'inbound', [{ type: 'audio', url: AUDIO_URL, text: 'el lunes' }], 'hola')))
      .toBe('hola el lunes');
  });

  it('leaves out a photo description and an outbound transcript', () => {
    expect(leadWords(message('a', 'inbound', [{ type: 'image', url: PHOTO_URL, text: 'casa en venta' }], 'hola')))
      .toBe('hola');
    expect(leadWords(message('a', 'outbound', [{ type: 'audio', url: AUDIO_URL, text: 'x' }], 'hola'))).toBe('hola');
  });
});

describe('readLeadMedia', () => {
  it('transcribes an inbound voice note, saves it and shows it to the model', async () => {
    const { input } = run([message('m1', 'inbound', [{ type: 'audio', url: AUDIO_URL }])]);

    const result = await readLeadMedia(deps(), input);

    expect(fetched.map((call) => call.url)).toEqual([AUDIO_URL]);
    expect(result.messages[0]!.attachments[0]!.text).toBe('hola, el lunes a las cinco');
    expect(result.unopened).toBe(false);
    expect(executeCommand).toHaveBeenCalledWith(
      expect.anything(),
      'message.media_describe',
      { message_id: 'm1', url: AUDIO_URL, text: 'hola, el lunes a las cinco' },
      CTX,
      undefined,
    );
  });

  it('lets the SDK read the image type from the bytes when the host type is generic', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const pngUrl = 'https://files.example.com/plano';
    const generic = (async (url: string | URL | Request) => {
      fetched.push({ url: String(url), headers: {} });
      return new Response(png, { headers: { 'content-type': 'application/octet-stream' } });
    }) as typeof fetch;
    const mediaTypes: unknown[] = [];
    const vision = new MockLanguageModelV4({
      doGenerate: async (options) => {
        for (const message of options.prompt) {
          if (message.role !== 'user' || !Array.isArray(message.content)) continue;
          for (const part of message.content) {
            if (part.type === 'file') mediaTypes.push(part.mediaType);
          }
        }
        return textStep('Plano de una casa.') as never;
      },
    });
    const { input } = run([message('m1', 'inbound', [{ type: 'image', url: pngUrl }])]);

    const result = await readLeadMedia(deps({
      fetchImpl: generic,
      modelFor: async () => ({ model: vision }),
    }), input);

    expect(mediaTypes).toEqual(['image/png']);
    expect(result.messages[0]!.attachments[0]!.text).toBe('Plano de una casa.');
  });

  it('describes an inbound photo with the images slot and saves it', async () => {
    const { input } = run([message('m1', 'inbound', [{ type: 'image', url: PHOTO_URL }])]);

    const result = await readLeadMedia(deps({
      modelFor: async () => ({ model: visionModel('Fachada de una casa blanca.') }),
    }), input);

    expect(fetched.map((call) => call.url)).toEqual([PHOTO_URL]);
    expect(result.messages[0]!.attachments[0]!.text).toBe('Fachada de una casa blanca.');
    expect(executeCommand).toHaveBeenCalledWith(expect.anything(), 'message.media_describe', expect.objectContaining({
      message_id: 'm1', url: PHOTO_URL, text: 'Fachada de una casa blanca.',
    }), CTX, undefined);
  });

  it('fetches nothing when the host sent text', async () => {
    const { input } = run([message('m1', 'inbound', [{ type: 'audio', url: AUDIO_URL, text: 'ya lo dijo' }])]);

    const result = await readLeadMedia(deps(), input);

    expect(fetched).toEqual([]);
    expect(result.unopened).toBe(false);
  });

  it('leaves the prompt as it was when the slot is not bound', async () => {
    const messages = [message('m1', 'inbound', [{ type: 'audio', url: AUDIO_URL }])];
    const { input } = run(messages);

    const result = await readLeadMedia(deps({ modelFor: async () => null }), input);

    expect(fetched).toEqual([]);
    expect(result.messages).toBe(messages);
    expect(result.unopened).toBe(false);
  });

  it('never reads a link older than the last outbound message', async () => {
    const messages = [
      message('old', 'inbound', [{ type: 'audio', url: AUDIO_URL }]),
      message('out', 'outbound', [], 'hola'),
    ];
    const { input } = run(messages);

    await readLeadMedia(deps(), input);

    expect(fetched).toEqual([]);
  });

  it('never opens the media of a message the lead deleted', async () => {
    const deleted = { ...message('gone', 'inbound', [{ type: 'audio', url: AUDIO_URL }]), deletedAt: new Date('2030-01-01T10:00:00Z') };
    const { input } = run([deleted]);

    const result = await readLeadMedia(deps(), input);

    expect(fetched).toEqual([]);
    expect(result.unopened).toBe(false);
  });

  it('keeps the link without text when the download fails, marks it unopened and logs no url', async () => {
    failFetch = true;
    const { input } = run([message('m1', 'inbound', [{ type: 'image', url: PHOTO_URL }])]);

    const result = await readLeadMedia(deps({
      modelFor: async () => ({ model: visionModel('unused') }),
    }), input);

    expect(result.messages[0]!.attachments[0]!.text).toBeUndefined();
    expect(result.unopened).toBe(true);
    expect(executeCommand).not.toHaveBeenCalled();
    const logged = vi.mocked(console.log).mock.calls.map((call) => String(call[0])).join('\n');
    expect(logged).toContain('"event":"lead_media_failed"');
    expect(logged).toContain('"reason":"http_error"');
    expect(logged).not.toContain('files.example.com');
  });

  it('signs with the good webhook secrets only, and never with a secret that cannot be read or is not whsec_', async () => {
    const { input } = run([message('m1', 'inbound', [{ type: 'audio', url: AUDIO_URL }])]);

    await readLeadMedia(deps(), input);

    expect(fetched[0]!.headers['webhook-signature']).toMatch(/^v1,/);
    expect(fetched[0]!.headers['webhook-signature']!.split(' ')).toHaveLength(1);
  });

  it('uses the stored text when another run already described the link', async () => {
    vi.mocked(executeCommand).mockRejectedValueOnce(new CommandError('invalid_input', 'already_described'));
    const reloaded = [message('m1', 'inbound', [{ type: 'audio', url: AUDIO_URL, text: 'lo guardó otro' }])];
    const { input } = run([message('m1', 'inbound', [{ type: 'audio', url: AUDIO_URL }])], {
      reload: async () => reloaded,
    });

    const result = await readLeadMedia(deps(), input);

    expect(result.messages[0]!.attachments[0]!.text).toBe('lo guardó otro');
    expect(result.unopened).toBe(false);
  });

  it('cuts a transcript to 4000 characters', async () => {
    const { input } = run([message('m1', 'inbound', [{ type: 'audio', url: AUDIO_URL }])]);

    await readLeadMedia(deps({
      modelFor: async () => ({ model: visionModel('x'), transcription: transcriptionModel('a'.repeat(5000)) }),
    }), input);

    const text = vi.mocked(executeCommand).mock.calls[0]![2] as { text: string };
    expect(text.text).toHaveLength(4000);
  });

  it('reads at most five links per run, newest first', async () => {
    const messages = Array.from({ length: 7 }, (_, index) =>
      message(`m${index}`, 'inbound', [{ type: 'audio', url: `https://files.example.com/${index}.ogg` }]));
    const { input } = run(messages);

    const result = await readLeadMedia(deps(), input);

    expect(fetched).toHaveLength(5);
    expect(fetched.map((call) => call.url)).not.toContain('https://files.example.com/0.ogg');
    expect(result.unopened).toBe(true);
  });
});
