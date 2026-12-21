import { LangfuseSpanProcessor } from '@langfuse/otel';
import { LangfuseVercelAiSdkIntegration } from '@langfuse/vercel-ai-sdk';
import { initTelemetry as initCoreTelemetry } from '@temari/core/telemetry';
import type { SpanProcessor } from '@opentelemetry/sdk-trace-node';
import { registerTelemetry } from 'ai';

/** Starts OTel (and Langfuse when both keys are set) and returns its shutdown. */
export function initTelemetry(): { shutdown(): Promise<void> } {
  const spanProcessors: SpanProcessor[] = [];
  const publicKey = process.env.LANGFUSE_PUBLIC_KEY;
  const secretKey = process.env.LANGFUSE_SECRET_KEY;
  if (publicKey && secretKey) {
    const baseUrl = process.env.LANGFUSE_BASE_URL;
    spanProcessors.push(new LangfuseSpanProcessor({
      publicKey,
      secretKey,
      ...(baseUrl ? { baseUrl } : {}),
    }));
    registerTelemetry(new LangfuseVercelAiSdkIntegration());
  }
  return initCoreTelemetry({ service: 'temari-worker', spanProcessors });
}
