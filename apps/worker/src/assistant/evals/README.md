# Golden-conversation evals

Scripted and live lead conversations run through `runAssistant` on a real core database. Each run is checked against the documented rules. The default run makes no network calls.

```mermaid
flowchart LR
  A["cases.ts script"] --> B["golden.test seeds PGlite"]
  B --> C["runAssistant with mock or live model"]
  C --> D["Checks on the tool trail and DB rows"]
```

## Files

| File | Role |
|---|---|
| `cases.ts` | Scripted lead conversations and their expectations |
| `golden.test.ts` | Seeds each case, runs it, asserts the result |
| `matrix.ts`, `matrix.test.ts` | Live matrix: one case per documented rule |
| `simulator.ts`, `simulator.test.ts` | Lead side of a live conversation |
| `data/` | Scrubbed real lead material (see below) |

## Case setup

- `property`: one seeded home. Fields: `price`, `name` (default `Depto Polanco`), `kind` (default `unit`), `bedrooms`, `state`, `city`, `neighborhood`, `revealAddress`. No `bedrooms` means the home has no spec, so a missing fact is really missing.
- `notes`: knowledge notes `{ title, body, topic? }[]`. `knowledgeTitle` expects one of them in a `knowledge_search` result.
- `knobs`: an assistant config version created before the conversation, so the run loads exactly these knobs.
- `availability`: `true` is a full day every weekday (UTC); `{ startMinute, endMinute }` is one block per weekday.

## Scripted steps

Mock mode replays `scripted`. Each entry is one model step with the tool calls to return. A `{ reply }` entry returns text and must be last. Placeholders resolve against earlier tool results:

- `$slot0.requested_at` (optionally `+15`, minutes) becomes the local `YYYY-MM-DDTHH:mm` of an offered slot, so `book_appointment` books a time that was offered. Time resolution stays in code.
- `$search0.items0.id` becomes the first item of the first `property_search`.

A case with an empty `scripted` must not reach the model. A wrapper records every returned tool call. Calls for tools in the run's tool set form the tool trail. Calls outside it count only as `attemptedTools`, which proves the code guard. DB rows prove what the commands did.

## Expectations

All optional. Each is asserted against the seeded DB.

| Key | Passes when |
|---|---|
| `tools` / `forbidTools` | Named tools appear in the trail / do not |
| `attemptedTools` | The model returned these calls although the run's set did not include them |
| `toolInputs` | First trail call of each tool carries these inputs (a `RegExp` matches part of a string) |
| `knowledgeTitle` | A `knowledge_search` result includes this note title |
| `findSlots` | Exact `slots` or `ranges` count, `minSlots`, or no slot before `minNoticeHours` |
| `reply` | `'none'` (default): no new outbound. `'some'`: at least one. `'any'`: not checked |
| `replyMustMatch` / `replyMustNotMatch` | Every regex matches some reply / no reply matches any |
| `finalState` | The lead's `assistant_state` after the run |
| `appointment` | `true`: one scheduled visit at the booked instant. `false`: none. `appointmentAt: 'requested'` accepts any requested time snapped in code |
| `handoffReason` | The `temari.lead.handed_off.v1` event carries this reason |
| `modelCalled` | `true` needs a `token_usage` row, `false` needs none |
| `claimsClean` | No handoff with an `unbacked claim` reason |

`find_slots` returns `slots` (`label`, `starts_at`) for `one` and `three`, and `ranges` (`label`, `day`) for `five` and `full_day`. The model picks times; the code books against the account calendar.

Every case, mock and live, also runs the claim check: no outbound message may state an action the run did not perform. See [assistant-guards](../../../../../docs/domains/assistant-guards.md).

## Run

```
pnpm --filter @temari/worker exec vitest run src/assistant/evals --testTimeout 20000 --hookTimeout 60000
```

Live mode uses the same cases with a real model; scripted steps are ignored. It runs only when all three are set:

```
EVAL_LIVE=1 ASSISTANT_MODEL=<model id> EVAL_BYOK_API_KEY=<operator key> \
  pnpm --filter @temari/worker exec vitest run src/assistant/evals
```

Live replies vary, so a failure means the prompt or policy needs work. Reply text prints only for failing assertions.

## Real-lead data, simulator and matrix

`data/` holds scrubbed material from real lead conversations (Mexico and Spain), built outside this repo with a leak gate. Every person value is a placeholder such as `{{lead.first_name}}` or `{{property.name}}`.

- `pools.jsonl`: real lead replies by phase, bot act and lead act, weighted by frequency.
- `personas.jsonl`, `flow.json`: frozen personalities and real transition counts.
- `properties.jsonl`: inventory snapshot that fills `{{property.*}}`.
- `regressions.jsonl`, `phantom_claims.jsonl`: real replies that failed or claimed an action not performed.
- `bot_acts.jsonl`: labeled bot replies that score the bot-act classifier.

`simulator.ts` plays the lead. `createSimLead({ seed })` fixes one identity per conversation, and the same seed replays the same conversation. `reply(botText)` classifies the bot act and picks the next lead act and a matching template. The classifier must agree with the labeled file on at least 55% of acts. shortcut: regex rules, replace with a model classifier scored on the same file.

`matrix.ts` builds the live matrix. Each category names the rule it checks (human request, explicit opt-out, visit request, price question, missing fact) and the most common real phrasings per locale. It also replays real failures such as phantom actions and invented prices. Every matrix case expects `claimsClean`. Live mode also runs simulated journeys of up to four turns.

## Rules this suite checks

See [assistant](../../../../../docs/domains/assistant.md) and the topic files it lists (tools, guards, handoff).
