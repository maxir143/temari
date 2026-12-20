# Usage

Terms are defined in [glossary](../glossary.md). The account-scoped token analytics for [model calls](../glossary.md).

## Purpose

Moves the Phase 0 metric (time to first contact, contact rate and appointments booked per 100 leads) by making model spend visible per day, provider, model and slot, so the assistant can be tuned without adding a billing gate.

## Rules

- **`model_calls` stores one row per call: account, lead, purpose, provider, model, slot, prompt version, input/output tokens, cache read/write tokens, reasoning tokens, latency, outcome and a short error status** — usage moves with model, prompt or provider; the row keeps the facts needed to compare them.
- **A run sums tokens per step from the AI SDK usage object** — a tool-calling turn makes several model steps and the row reports the whole run, including cache and reasoning details.
- **Cache and reasoning tokens default to 0 when a provider does not report them** — a missing detail must not block recording the call.
- **No prompt, conversation history or reply text is stored** — leads' words and model output are private; only counts, metadata and an error status are kept.
- **`usage.summary` accepts a range whose `to` minus `from` is at most 90 days, grouping the account's `model_calls` by UTC day, provider, model and slot with totals per provider** — analytics stays bounded and tenant-scoped, and the panel range picker uses 7/30/90 days.
- **Cost is not computed** — AI SDK v7 reports tokens, not money, and OpenAI/Anthropic have no pricing API; a price table can be added outside the database until then.
