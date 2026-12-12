# Golden-conversation evals

`cases.ts` holds eleven scripted lead conversations. `golden.test.ts` seeds each one in
PGlite, runs `runAssistant` against a real core DB and checks the result. No network,
no mail provider and no API server are involved in the default run.

A case may seed one property (`property`) for the fact cases: its operation price, an
optional bedrooms spec, and whether the private address is revealed. Seeding a property
with no `bedrooms` leaves it without any spec, so a missing fact is really missing.

Run the whole eval folder:

```
pnpm --filter @temari/worker exec vitest run src/assistant/evals --testTimeout 20000 --hookTimeout 60000
```

Mock mode is the default. `MockLanguageModelV4` replays `scripted`: each entry is one
model step with the tool calls to return; a `{ reply }` entry returns that text instead
and must be the last step, so every trailed tool call precedes the reply. A
`$slot0.user_id` or `$slot0.starts_at` value is replaced by the first slot in the
`find_slots` result from an earlier step, so booking uses an actually offered slot; a
`$search0.items0.id` value is replaced by the first item of the first `property_search`
result, so `property_get` reads a property the search actually returned. A case with an
empty `scripted` must not reach the model at all. A model wrapper records every returned
tool call as the tool trail; DB rows prove what the commands did.

Expectations (all optional, asserted against the seeded DB):

- `tools` — each named tool must appear in the trail; `forbidTools` must not.
- `toolInputs` — the first trail call of each named tool carries at least these inputs
  (for example the qualification fields `qualify` saved).
- `reply: 'none'` — no new outbound message (the default); `'some'` — at least one new
  outbound message on the owned conversation.
- `replyMustMatch` — at least one reply matches every regex; `replyMustNotMatch` —
  no reply matches any regex (used to keep property facts out of answers).
- `finalState` — the lead's `assistant_state` after the run.
- `appointment: true` — exactly one scheduled appointment for the lead, at the
  `starts_at` of an offered slot; `false` — none.
- `modelCalled` — `true` requires a `model_calls` row, `false` requires none.

Live mode uses the same cases and assertions with a real model (scripted steps are
ignored). It runs only when all three are set:

```
EVAL_LIVE=1 ASSISTANT_MODEL=<model id> EVAL_BYOK_API_KEY=<operator key> \
  pnpm --filter @temari/worker exec vitest run src/assistant/evals
```

Without them the live block is skipped. Live replies are nondeterministic, so a
failure means the prompt or policy needs work, not that the script was wrong.
Reply text is never printed on success; only failing assertions show it.
