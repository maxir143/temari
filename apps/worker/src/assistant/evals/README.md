# Golden-conversation evals

`cases.ts` holds nineteen scripted lead conversations. `golden.test.ts` seeds each one in
PGlite, runs `runAssistant` against a real core DB and checks the result. No network,
no mail provider and no API server are involved in the default run.

A case may seed one property (`property`) for the fact cases: its operation price, an
optional bedrooms spec, and whether the private address is revealed. Seeding a property
with no `bedrooms` leaves it without any spec, so a missing fact is really missing.

A case may pin knobs (`knobs`): the harness creates an assistant config version with
`assistant_config.create` — the given knobs spread over the built-in defaults — before
the lead's conversation exists, so the conversation pins it and the run loads exactly
those knobs. `availability` seeds a member's agent availability: `true` is a full day
every weekday (UTC); `{ startMinute, endMinute }` is one block per weekday.

Run the whole eval folder:

```
pnpm --filter @temari/worker exec vitest run src/assistant/evals --testTimeout 20000 --hookTimeout 60000
```

Mock mode is the default. `MockLanguageModelV4` replays `scripted`: each entry is one
model step with the tool calls to return; a `{ reply }` entry returns that text instead
and must be the last step, so every trailed tool call precedes the reply. Placeholders
resolve against earlier tool results of the same conversation: a `$slot0.requested_at`
value (optionally `$slot0.requested_at+15`, minutes) becomes the local
"YYYY-MM-DDTHH:mm" wall-clock stamp of an offered slot in the account's timezone, so
`book_appointment` books a time actually offered — time resolution happens in code,
not in the model; a `$search0.items0.id` value is replaced by the first item of the
first `property_search` result, so `property_get` reads a property the search actually
returned. A case with an empty `scripted` must not reach the model at all. A model
wrapper records every returned tool call: calls for tools in the run's tool set form
the tool trail; a call for a tool outside it (the code guard) only counts as
`attemptedTools`. DB rows prove what the commands did.

`find_slots` returns the offers mode's shape: `slots` (`label`, `starts_at`) for
`one`/`three`, `ranges` (`label`, `day`) for `five`/`full_day`; never a `user_id` —
the model picks times, the code picks the agent.

Expectations (all optional, asserted against the seeded DB):

- `tools` — each named tool must appear in the trail; `forbidTools` must not.
- `attemptedTools` — the model returned these tool calls even though the run's tool
  set did not include them (proves the code guard without executing anything).
- `toolInputs` — the first trail call of each named tool carries at least these inputs
  (for example the qualification fields `qualify` saved).
- `findSlots` — the `find_slots` result: exactly this many `slots` or `ranges` (each
  with a non-empty `label`, ranges also a local `day`), at least `minSlots` slots, or
  no slot earlier than `minNoticeHours` after the run started.
- `reply: 'none'` — no new outbound message (the default); `'some'` — at least one new
  outbound message on the owned conversation.
- `replyMustMatch` — at least one reply matches every regex; `replyMustNotMatch` —
  no reply matches any regex (used to keep property facts out of answers).
- `finalState` — the lead's `assistant_state` after the run.
- `appointment: true` — exactly one scheduled appointment for the lead, at the instant
  of the booked `requested_at`; by default that instant is the `starts_at` of an
  offered slot, and `appointmentAt: 'requested'` accepts any requested time snapped in
  code; `false` — none.
- `handoffReason` — the single `temari.lead.handed_off.v1` event in the outbox for the
  lead carries this reason (for example the `turn budget` pace handoff).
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
