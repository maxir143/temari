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
