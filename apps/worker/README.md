# Worker

Drains the outbox into subscribers, polls leased mailboxes and runs the assistant.

## Langfuse tracing (optional)

Tracing is off unless both keys are set. The worker registers an OpenTelemetry `NodeTracerProvider` with `LangfuseSpanProcessor`, registers `LangfuseVercelAiSdkIntegration` for AI SDK, and wraps each `generateText` call so traces are named `assistant.<purpose>` with `userId` = account id, `sessionId` = lead id, tags `[purpose]` and `prompt_version` metadata.

Environment variables:

- `LANGFUSE_PUBLIC_KEY` — Langfuse public key.
- `LANGFUSE_SECRET_KEY` — Langfuse secret key.
- `LANGFUSE_BASE_URL` — optional; defaults to `https://cloud.langfuse.com` (EU). US cloud: `https://us.cloud.langfuse.com`; self-hosted: your instance URL.

The worker flushes pending spans on shutdown before closing the database client.

Privacy: Langfuse receives prompts, lead messages and model replies from traced runs. Run a self-hosted Langfuse instance for MX/ES data. Independently of tracing, the worker keeps only per-account daily input/output token totals in the `token_usage` table for future limits; no prompts or replies are stored there.
