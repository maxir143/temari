# Usage

Terms are defined in [glossary](../glossary.md). The account-scoped token analytics for [assistant](../domains/assistant.md) model calls.

## Purpose

Moves the Phase 0 metric (time to first contact, contact rate and appointments booked per 100 leads) by making model spend visible per day, so the assistant can be tuned without adding a billing gate.

## Rules

- **`token_usage` stores one row per account and UTC day: input and output tokens** — the slim table keeps a per-account daily total for future limits; per-call detail lives in Langfuse traces, not Postgres.
- **A run adds each model step's input and output tokens from the AI SDK usage object to the account's day total** — a tool-calling turn makes several model steps and every step is counted.
- **No prompt, conversation history or reply text is stored** — leads' words and model output are private; only token counts are kept.
- **`usage.summary` accepts a range whose `to` minus `from` is at most 90 days, grouping the account's `token_usage` rows by day with a period total** — analytics stays bounded and tenant-scoped, and the panel range picker uses 7/30/90 days.
- **Cost is not computed** — AI SDK v7 reports tokens, not money, and OpenAI/Anthropic have no pricing API; a price table can be added outside the database until then.
- **Transcriptions and photo calls run through the AI SDK with telemetry on and inputs off (`functionId` `lead_media.transcribe` / `lead_media.image`), so Langfuse records each as one generation under the run's trace without the link or the file** — the trace shows the cost, not the lead's files, and no call is recorded twice.
- **Tokens of a photo description count toward the day's total; a transcription reports no usage, so it adds none** — the usage total stays what the provider reports.
- **No prompt, conversation history or reply text goes to logs or `token_usage`** — `token_usage` keeps only per-account daily input/output token totals; the log keeps the model, tokens, latency, prompt version and status only, and optional Langfuse tracing sends prompts and lead messages to Langfuse cloud.
