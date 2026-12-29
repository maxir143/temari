# Worker

Drains the outbox into subscribers, polls leased mailboxes and runs the assistant.

## Langfuse tracing (optional)

Tracing is off unless both keys are set. The worker registers an OpenTelemetry `NodeTracerProvider` with `LangfuseSpanProcessor`, registers `LangfuseVercelAiSdkIntegration` for AI SDK, and wraps each run in one root span `assistant.<purpose>` (`assistant.listen` for listening) with `userId` = account id, `sessionId` = lead id, tags `[purpose]` and `prompt_version` metadata. The main `generateText` call, the visit reading and each decision call (hint topics, history gate, visit consent; generations named `assistant.hint_topics`, `assistant.history_gate`, `assistant.visit_consent`, with token usage) sit under that one trace. A run that makes no model call still creates a root-only trace. Live evals tag each case `eval` with the case name as metadata.

Environment variables:

- `LANGFUSE_PUBLIC_KEY` — Langfuse public key.
- `LANGFUSE_SECRET_KEY` — Langfuse secret key.
- `LANGFUSE_BASE_URL` — optional; defaults to `https://cloud.langfuse.com` (EU). US cloud: `https://us.cloud.langfuse.com`.
- `LANGFUSE_TRACING_ENVIRONMENT` — optional; `dev` (compose default) or `prod`. Set `prod` on a production host; the Langfuse SDK reads it and tags every trace.

The worker flushes pending spans on shutdown before closing the database client.

Privacy: Langfuse receives prompts, lead messages and model replies from traced runs. Independently of tracing, the worker keeps only per-account daily input/output token totals in the `token_usage` table for future limits; no prompts or replies are stored there.
