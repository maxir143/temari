# Golden-conversation evals

`cases.ts` holds the scripted lead conversations. `golden.test.ts` seeds each one in
PGlite, runs `runAssistant` against a real core DB and checks the result. No network,
no mail provider and no API server are involved in the default run.

A case may seed one property (`property`) for the fact cases: its operation price, an
optional name (default `Depto Polanco`), kind (default `unit`; houses use `house`),
an optional bedrooms spec, optional place fields (`state`, `city`, `neighborhood`), and
whether the private address is revealed. Seeding a property with no `bedrooms` leaves it without any
spec, so a missing fact is really missing.

A case may seed knowledge notes (`notes`: `{ title, body, topic? }[]`) for the
knowledge-question cases; `knowledgeTitle` expects that note title in a `knowledge_search`
result of the run.

A case may pin knobs (`knobs`): the harness creates an assistant config version with
`assistant_config.create` — the given knobs spread over the built-in defaults — before
the lead's conversation exists, so the conversation pins it and the run loads exactly
those knobs. `availability` seeds the account's weekly availability: `true` is a full day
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
`one`/`three`, `ranges` (`label`, `day`) for `five`/`full_day`; no agent id —
the model picks times, the code books against the account calendar.

Expectations (all optional, asserted against the seeded DB):

- `tools` — each named tool must appear in the trail; `forbidTools` must not.
- `attemptedTools` — the model returned these tool calls even though the run's tool
  set did not include them (proves the code guard without executing anything).
- `toolInputs` — the first trail call of each named tool carries at least these inputs
  (for example the qualification fields `qualify` saved); a `RegExp` value matches part
  of the string input.
- `knowledgeTitle` — a `knowledge_search` result in the run includes a note with this
  title.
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
- `modelCalled` — `true` requires a `token_usage` row, `false` requires none.
- `reply: 'any'` — outbound messages are not checked (live matrix cases whose wording varies).
- `claimsClean` — no `lead.handed_off` event with an `unbacked claim` reason: the model itself
  did not state an action it skipped.

Every case, mock and live, also runs the claim check: no outbound message may state an action
(booked, handed off, sent, opted out) that the run did not perform (`../claims.ts`,
docs/domains/assistant.md).

Live mode uses the same cases and assertions with a real model (scripted steps are
ignored). It runs only when all three are set:

```
EVAL_LIVE=1 ASSISTANT_MODEL=<model id> EVAL_BYOK_API_KEY=<operator key> \
  pnpm --filter @temari/worker exec vitest run src/assistant/evals
```

Without them the live block is skipped. Live replies are nondeterministic, so a
failure means the prompt or policy needs work, not that the script was wrong.
Reply text is never printed on success; only failing assertions show it.

## Real-lead data, simulator and matrix

`data/` holds scrubbed material from real legacy lead conversations (Mexico and Spain). It is
built outside this repo by a medallion ETL with a leak gate; no names, phones or emails remain,
and every person value is a placeholder (`{{lead.first_name}}`, `{{agent.name}}`, `{{phone}}`,
`{{property.name}}`, `{{listing_url}}`, `{{date+Nd|D de MMMM}}`, …).

- `pools.jsonl` — real lead replies keyed by (phase, bot act, lead act), weighted by frequency.
- `personas.jsonl` — frozen personalities: traits, stated slots, real act sequence, CRM outcome.
- `flow.json` — real transition counts: what leads do after each bot act.
- `properties.jsonl` — an inventory snapshot that fills `{{property.*}}`.
- `regressions.jsonl` — real contexts where the legacy assistant failed on its next reply.
- `phantom_claims.jsonl` — real legacy replies that claimed an action never performed.
- `bot_acts.jsonl` — labeled legacy bot replies that score the bot-act classifier.

`simulator.ts` is the lead side of a live conversation:

- `createSimLead({ seed })` picks a persona and builds one fake identity (name, phone, email,
  agent, property) that fills every placeholder the same way for the whole conversation.
- The same seed replays the same conversation; no placeholder survives a fill; date
  placeholders resolve against the given clock in the template's format.
- `reply(botText)` classifies the assistant's reply into a bot act (the last question decides;
  a priced property list is a recommendation), then picks the lead act — the persona's real
  sequence in `replay` mode, the real transition counts in `sample` mode — and a weighted real
  template that does not contradict the persona's budget, currency, bedrooms or operation.
- The classifier agrees with the labeled legacy replies on at least 55% of `bot_acts.jsonl` at
  the act-family level (question vs recommendation vs scheduling…); `simulator.test.ts` holds
  the floor. shortcut: regex rules, replace with a model classifier scored on the same file.

`matrix.ts` builds the live matrix: each category names the documented rule it encodes and
uses the highest-weight real phrasings per locale (human request → handoff, explicit opt-out,
visit request → `find_slots`, price question → `property_get`, missing fact → "an agent will
confirm"), plus replays of real legacy failures (phantom actions, wrong opt-outs, invented
prices: a price the legacy reply invented must not appear). Every matrix case expects
`claimsClean`. The same build always yields the same cases.

Live mode also runs simulated journeys: a seeded simulated lead talks to the assistant for up
to four turns, and every turn passes the claim check.
