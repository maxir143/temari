# Worker

The worker runs the background work. It drains the outbox, sends signed webhooks, runs the assistant and fetches lead media. Every side effect runs here, after the command that caused it has committed.

The diagram answers one question: where the work comes from and where it goes.

```mermaid
flowchart LR
  outbox[("Outbox table")]
  drain["Drain loop: claim, run, mark done or failed"]
  subs["Subscribers: one set per event type"]
  assistant["Assistant runs"]
  webhooks["Webhook fan-out and delivery"]
  host["Host endpoint"]
  outbox --> drain --> subs
  subs --> assistant
  subs --> webhooks
  webhooks -->|"signed POST"| host
```

## In and out

- **In:** outbox rows. An `outbox` insert notifies `temari_outbox`, and the worker wakes up. `POLL_MS` (default `1000`) is the fallback for scheduled retries and lost notifications.
- **Out:** commands in `core` (state changes and new outbox rows), signed POSTs to host webhook URLs, signed GETs for lead media links, model calls for the assistant, traces to Langfuse when its keys are set, and a health endpoint on `WORKER_HEALTH_PORT`.

## The drain loop

1. Claim a batch of due rows with `SKIP LOCKED`. Rows of an open lane are not claimed.
2. Run each event's subscribers in order. A subscriber that throws fails the row.
3. Success marks the row `done`. A failure queues the row again after a backoff that doubles up to one hour. After 20 attempts the row is `failed` and keeps its envelope. Only a retryable failure counts toward opening a lane.

The lane rules (opening, probing, closing) are in [docs/domains/webhooks.md](../../docs/domains/webhooks.md#lanes). The design is in [docs/architecture.md](../../docs/architecture.md) (D2 and D8).

## Subscribers

- **Assistant:** `src/assistant/triggers.ts` maps events such as `message.received`, `lead.ingested` and `assistant.due` to assistant runs. A run holds a per-lead lease, so one lead gets one reply at a time. Its rules are in `docs/domains/assistant*.md`.
- **Webhooks:** the fan-out command turns one event into one delivery per active subscription. Each delivery is signed and posted on its own. The consumer contract is [src/WEBHOOKS.md](src/WEBHOOKS.md).
- **Lead media:** voice notes and photos are fetched only when the account binds the `transcripts` or `images` slot and the link has no text. See the media rules in [docs/deploy.md](../../docs/deploy.md#lead-media-links).

## Health

`GET /health` on `WORKER_HEALTH_PORT` returns 200 when the DB answers. It returns 503 when the DB does not answer and while the worker shuts down. Responses send `Cache-Control: no-store`. Without `WORKER_HEALTH_PORT` the server does not start.

## Main files

| File | Role |
| --- | --- |
| `src/main.ts` | boot, env checks, loops and shutdown |
| `src/drain.ts` | claim, run, mark done or failed for each row |
| `src/subscribers.ts` | event type to subscriber list |
| `src/lanes.ts` | lane probe and open or close alerts |
| `src/webhooks.ts` | fan-out and signed delivery, with the pinned DNS lookup |
| `src/assistant/run.ts` | one assistant turn |
| `src/assistant/triggers.ts` | events that start assistant work |
| `src/assistant/lead-media.ts` | reads lead voice notes and photos |
| `src/health.ts` | the health endpoint |
| `src/telemetry.ts` | logs, metrics, traces and Langfuse setup |

## Run and test

```sh
pnpm dev                                   # from the repository root, with the stack up
pnpm --filter @temari/worker test          # unit tests
pnpm --filter @temari/worker typecheck
```

Root setup, env and gates: [README.md](../../README.md) and [CLAUDE.md](../../CLAUDE.md).

## Langfuse tracing (optional)

Tracing is off unless both keys are set. The worker registers an OpenTelemetry `NodeTracerProvider` with `LangfuseSpanProcessor`, registers `LangfuseVercelAiSdkIntegration` for AI SDK, and wraps each run in one root span `assistant.<purpose>` (`assistant.listen` for listening) with `userId` = account id, `sessionId` = lead id, tags `[purpose]` and `prompt_version` metadata. The main `generateText` call, the visit reading and each decision call (hint topics, history gate, visit consent; generations named `assistant.hint_topics`, `assistant.history_gate`, `assistant.visit_consent`, with token usage) sit under that one trace. A run that makes no model call still creates a root-only trace. Live evals tag each case `eval` with the case name as metadata.

Environment variables:

- `LANGFUSE_PUBLIC_KEY`: Langfuse public key.
- `LANGFUSE_SECRET_KEY`: Langfuse secret key.
- `LANGFUSE_BASE_URL`: optional; defaults to `https://cloud.langfuse.com` (EU). US cloud: `https://us.cloud.langfuse.com`.
- `LANGFUSE_TRACING_ENVIRONMENT`: optional; `dev` (compose default) or `prod`. Set `prod` on a production host; the Langfuse SDK reads it and tags every trace.

The worker flushes pending spans on shutdown before closing the database client.

Privacy: Langfuse receives prompts, lead messages and model replies from traced runs. Independently of tracing, the worker keeps only per-account daily input/output token totals in the `token_usage` table for future limits; no prompts or replies are stored there.

Assistant evals: [src/assistant/evals/README.md](src/assistant/evals/README.md).
