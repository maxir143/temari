# Activities

Terms are defined in [glossary](../glossary.md). An [Activity](../glossary.md) is `call | appointment | notification`; a booked appointment is the conversion point.

## Rules

- **An activity is an item on a lead or deal, never an "event"** — "event" keeps its meaning as the outbox contract.
- **An appointment lasts 15–240 minutes and defaults to 60** — why: TODO(owner).
- **An Account has at most 50 availability slots and they may not overlap** — why: TODO(owner).
- **An appointment must start and end inside one availability slot in that slot's timezone** — brokers think in local working hours, not UTC.
- **Scheduled appointments may overlap only up to the account's visit capacity (1–50, default 1)** — a double-booked calendar breaks the promise made to the lead.
- **Booking serializes on the account row** — one row lock per account is enough because availability, visit capacity and appointments are all account-scoped.
- **A slot ending at minute 1440 means local midnight** — the end belongs to the next day, so it must not be read as 00:00 of the starting day.
- **Booking moves the lead stage to `appointment`, but keeps a `trash` stage** — the funnel records the visit without silently reopening a lead someone discarded.
- **A lead has at most one future scheduled appointment** — overlapping capacity must never double-book one lead.
- **A booking needs 60 minutes of notice; the assistant's `find_slots` starts two hours out** — a visit booked minutes away cannot be honored.
- **The assistant books only while the lead's assistant state is `active`** — a handoff or opt-out must not be undone by a tool call already in flight.
- **Cancelling an appointment keeps the lead stage** — a cancelled visit does not erase that the lead reached the appointment step.
- **Only a scheduled appointment occupies capacity** — a cancelled one frees the account calendar for the same time again.
- **`appointment.book` refusals carry a stable `reason` the client can show** — a human must know why a visit was refused (too soon, outside availability, slot taken…).
- **A visit [outcome](../glossary.md) is `held` or `no_show`, recorded on a started appointment by `appointment.outcome`** — only a scheduled appointment whose start time has passed can be recorded; a future, cancelled or already-recorded visit is rejected.
- **Only `api_key` and `operator` record a visit outcome** — the outcome is a human or host report, never an assistant guess.
- **`done` always carries an outcome and a non-`done` activity never does** — a report can tell how a visit ended without a second table, and a cancelled or scheduled visit has no result yet.
- **On `no_show` a `handoff` lead returns to `active`; `paused` and `opted_out` keep their state and the lead stage never changes** — a missed visit reopens the assistant conversation only when a human had not paused or opted the lead out, and recording an outcome is not a funnel step.
- **A `no_show` outcome triggers the assistant's `rebook` offer** — a missed visit is recoverable only if someone reaches out to book another time (see [assistant](assistant.md)).
- **`call.log` records a past call as an activity with kind `call`, status `done`, `starts_at` and `direction` (`inbound | outbound`), plus optional `duration_seconds` (1–86400), `performed_by` (1–120) and `note` (1–2000); it emits no event and changes neither lead stage nor assistant state** — a call that already happened is context for the assistant, not a scheduled visit or a funnel step.
- **A call with `duration_seconds` stores `ends_at = starts_at + duration`; without it `ends_at` stays null** — the activity keeps the known end without inventing a duration.
- **Only `api_key` and `operator` log calls; a repeated Ref pair returns the stored activity with `created: false` and stores nothing new** — the model cannot invent past calls, and a host retry stays idempotent.
- **`lead.get` returns the last 20 logged calls** — why: a host must read back what it logged.
- **No calendar sync** — Temari is the source of truth for the wedge; external calendars come after pilot feedback.

## Decisions

### Availability is account-level, checked at booking

- **Problem:** a 09:00–17:00 slot in Mexico City is a different UTC window on different dates, and the account calendar must not depend on the client's local clock.
- **Choice:** one calendar per account: store weekday, local start/end minutes and an IANA timezone; resolve the requested instant in that timezone, lock the account row and count overlapping scheduled appointments against `visit_capacity` inside one transaction. Agent assignment is host business, carried in appointment metadata.
- **Keep aligned:** [availability contract](../../packages/contracts/src/commands/activity.ts), [booking handler](../../packages/core/src/commands/appointment-book.ts), [slot helper](../../packages/core/src/assistant/slots.ts).

### Known limit: DST fall-back slot

- **Problem:** on a DST fall-back night, `findOpenSlots` resolves an ambiguous wall-clock end to the later instant, so that one slot spans two real hours and may be hidden by a nearby booking. Conservative (never double-books); fix if brokers book across 01:00–03:00 on that night.
- **Choice:** keep the conservative resolution until a broker reports bookings in that window; booking still checks real instants and rejects overlaps.
- **Keep aligned:** [slot helper](../../packages/core/src/assistant/slots.ts), [booking handler](../../packages/core/src/commands/appointment-book.ts).
