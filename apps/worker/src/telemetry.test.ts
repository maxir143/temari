import { afterEach, describe, expect, it, vi } from 'vitest';
import { initTelemetry, shutdownTelemetry } from './telemetry.ts';

describe('telemetry', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('is a no-op without Langfuse env vars', async () => {
    const previous = {
      publicKey: process.env.LANGFUSE_PUBLIC_KEY,
      secretKey: process.env.LANGFUSE_SECRET_KEY,
      baseUrl: process.env.LANGFUSE_BASE_URL,
    };
    delete process.env.LANGFUSE_PUBLIC_KEY;
    delete process.env.LANGFUSE_SECRET_KEY;
    delete process.env.LANGFUSE_BASE_URL;
    const fetch = vi.spyOn(globalThis, 'fetch');
    try {
      expect(() => initTelemetry()).not.toThrow();
      await expect(shutdownTelemetry()).resolves.toBeUndefined();
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      if (previous.publicKey === undefined) delete process.env.LANGFUSE_PUBLIC_KEY;
      else process.env.LANGFUSE_PUBLIC_KEY = previous.publicKey;
      if (previous.secretKey === undefined) delete process.env.LANGFUSE_SECRET_KEY;
      else process.env.LANGFUSE_SECRET_KEY = previous.secretKey;
      if (previous.baseUrl === undefined) delete process.env.LANGFUSE_BASE_URL;
      else process.env.LANGFUSE_BASE_URL = previous.baseUrl;
    }
  });
});
