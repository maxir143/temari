# Activities

Terms are defined in [glossary](../glossary.md). An [Activity](../glossary.md) is `call | appointment | notification`; a booked appointment is the conversion point.

## Rules

- **An activity is an item on a lead or deal, never an "event"** — "event" keeps its meaning as the outbox contract.
- **An appointment lasts 15–240 minutes and defaults to 60** — why: TODO(owner).
- **An agent has at most 50 availability slots and they may not overlap** — why: TODO(owner).
- **An appointment must start and end inside one availability slot in that slot's timezone** — brokers think in local working hours, not UTC.
- **Two scheduled appointments for one agent may not overlap** — a double-booked agent breaks the promise made to the lead.
- **Booking serializes on the agent's membership row** — one row lock per agent is enough because both availability and appointments are scoped to the account.
- **A slot ending at minute 1440 means local midnight** — the end belongs to the next day, so it must not be read as 00:00 of the starting day.
- **Booking moves the lead stage to `appointment`, but keeps a `trash` stage** — the funnel records the visit without silently reopening a lead someone discarded.
- **A lead has at most one future scheduled appointment** — two agents booking the same lead would double-book the lead even if the agents are free.
- **A booking needs 60 minutes of notice; the assistant's `find_slots` starts two hours out** — a visit booked minutes away cannot be honored.
- **The assistant books only while the lead's assistant state is `active`** — a handoff or opt-out must not be undone by a tool call already in flight.
- **Cancelling an appointment keeps the lead stage** — a cancelled visit does not erase that the lead reached the appointment step.
- **Only a scheduled appointment occupies a slot** — a cancelled one frees the agent for the same time again.
- **No calendar sync** — Temari is the source of truth for the wedge; external calendars come after pilot feedback.

## Decisions

### Availability is agent-local, checked at booking

- **Problem:** a 09:00–17:00 slot in Mexico City is a different UTC window on different dates, and an agent's availability is not global.
- **Choice:** store weekday, local start/end minutes and an IANA timezone per agent; resolve the requested instant in that timezone and check overlap inside one transaction.
- **Keep aligned:** [availability contract](../../packages/contracts/src/commands/activity.ts), [booking handler](../../packages/core/src/commands/appointment-book.ts), [slot helper](../../packages/core/src/assistant/slots.ts).

### Known limit: DST fall-back slot

- **Problem:** on a DST fall-back night, `findOpenSlots` resolves an ambiguous wall-clock end to the later instant, so that one slot spans two real hours and may be hidden by a nearby booking. Conservative (never double-books); fix if brokers book across 01:00–03:00 on that night.
- **Choice:** keep the conservative resolution until a broker reports bookings in that window; booking still checks real instants and rejects overlaps.
- **Keep aligned:** [slot helper](../../packages/core/src/assistant/slots.ts), [booking handler](../../packages/core/src/commands/appointment-book.ts).
