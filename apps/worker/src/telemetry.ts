import { LangfuseSpanProcessor } from '@langfuse/otel';
import { LangfuseVercelAiSdkIntegration } from '@langfuse/vercel-ai-sdk';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { registerTelemetry } from 'ai';

let processor: LangfuseSpanProcessor | undefined;
let provider: NodeTracerProvider | undefined;

/** Starts Langfuse tracing when both keys are set; otherwise does nothing. */
export function initTelemetry(): void {
  const publicKey = process.env.LANGFUSE_PUBLIC_KEY;
  const secretKey = process.env.LANGFUSE_SECRET_KEY;
  if (!publicKey || !secretKey) return;
  const baseUrl = process.env.LANGFUSE_BASE_URL;
  processor = new LangfuseSpanProcessor({
    publicKey,
    secretKey,
    ...(baseUrl ? { baseUrl } : {}),
  });
  provider = new NodeTracerProvider({ spanProcessors: [processor] });
  provider.register();
  registerTelemetry(new LangfuseVercelAiSdkIntegration());
}

/** Flushes and shuts down Langfuse tracing; a no-op when telemetry is off. */
export async function shutdownTelemetry(): Promise<void> {
  const currentProcessor = processor;
  const currentProvider = provider;
  processor = undefined;
  provider = undefined;
  if (!currentProcessor || !currentProvider) return;
  await currentProcessor.forceFlush();
  await currentProvider.shutdown();
}
