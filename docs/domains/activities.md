# Activities

Terms are defined in [glossary](../glossary.md). An [Activity](../glossary.md) is `call | appointment` today (`notification` is planned); a booked appointment is the conversion point.

## Rules

- **An activity is a scheduled or logged item on a lead or account, never an "event"** — "event" keeps its meaning as the outbox contract.
- **An appointment lasts 15–240 minutes and defaults to 60** — the bounds refuse a one-minute or all-day visit that would block a calendar slot by mistake.
- **An Account has at most 50 availability slots and they may not overlap** — overlapping windows would count the same open time twice, and the cap keeps one save small enough to check in full.
- **An appointment must start and end inside one availability slot in that slot's timezone** — brokers think in local working hours, not UTC.
- **Scheduled appointments may overlap only up to their calendar's visit capacity (1–50, default 1; the default calendar uses the account's)** — a double-booked calendar breaks the promise made to the lead.
- **Calendars are independent: a visit counts only against its own calendar, so one person on two calendars can be double-booked** — each calendar has its own hours and capacity by design; one-visit-per-lead still spans all calendars.
- **`calendar.set` creates or fully replaces a named calendar (name slug, timezone, `visit_capacity` default 1, slots checked like `availability.set`); at most 20 per account** — agents pick a calendar by name, the default stays untouched.
- **`calendar.delete` is refused with `conflict` while an assistant config uses the calendar or a scheduled future appointment sits on it; past appointments of a deleted calendar read as the default calendar** — the history keeps its rows, but the calendar name is gone.
- **A booking takes the named `calendar`, else the lead's pinned agent calendar, else the default; `appointment.update` keeps the visit on its calendar** — the agent per use case books on its own hours without naming them every time.
- **`appointment.book` and `update` take `mode` (`in_person` default | `online`) and `meeting_url` (https, max 2000); a link needs `online`, and changing to `in_person` clears it** — an online visit carries its link, an in-person visit never shows a stale one.
- **Booking serializes on the account row** — one row lock per account is enough because availability, visit capacity and appointments are all account-scoped.
- **Every appointment path locks in one order: account, then lead, then activity; the account lock is `for no key update`** — one order prevents deadlocks between booking, update, outcome and reminder sends, while `no key update` still serializes bookings without blocking the key-share lock an insert or send takes on the account row.
- **A slot ending at minute 1440 means local midnight** — the end belongs to the next day, so it must not be read as 00:00 of the starting day.
- **A lead visit moves the lead stage to `appointment`; a booking with no lead moves no stage** — the funnel records a visit without touching a busier calendar entry or reopening a lead someone discarded.
- **An appointment is the only activity that may have no lead or carry a property link; a call always has a lead and no property** — database CHECKs keep every other kind lead-bound and property-free while allowing busy time and unit-linked visits.
- **A booking with no lead is busy time and requires `force`; a visit carries an optional property (`property_id` or the host ref pair, which excludes `property_id`) that defaults to the lead's anchor, while explicit `null`, no anchor or no lead makes it account-level** — a host imports its own calendar and connects visits to the unit the lead saw; unknown or another account's property is refused and an inactive property is allowed.
- **`force: true` is `api_key` or `operator` only and skips notice, past time, availability, capacity and one-visit-per-lead checks; it never skips lead existence or stage, property existence, end after start or ref idempotency** — a host records a visit its calendar already agreed without letting the assistant bypass safeguards.
- **Every scheduled appointment occupies one place of visit capacity, busy time included; `force` bypasses the check at write time but later bookings and `findOpenSlots` still count it** — blocking a slot must reduce available capacity like a lead visit (with capacity 3, one busy time leaves two).
- **`appointment.cancel` takes exactly one of `activity_id` or the host ref pair, locks the row, and cancels any scheduled appointment including busy time** — a host cancels with its own id and a cancellation frees capacity and reminders.
- **`appointment.update` takes exactly one of `activity_id` or the host ref pair plus at least one change (`starts_at`, `duration_minutes`, `property_id`, `note`, `metadata`), only on a scheduled appointment, keeps the same row, id and ref, and omits nothing it was not sent** — a host moves or edits a visit without breaking its own ref; `duration_minutes` omitted keeps the current length.
- **A new time or length on `appointment.update` runs the same booking checks (notice, availability, capacity, lead state) and excludes this visit itself from the overlap count and one-visit-per-lead; a change of only note, metadata or property runs no calendar checks** — moving a visit must not collide with itself or bypass the calendar, while an edit to its note must not be blocked by the schedule.
- **`appointment.update` is `api_key`, `operator` or `assistant`; `force` is `api_key` or `operator` only, and the assistant is refused on an opted-out, paused, trashed or discarded lead while `handoff` is allowed** — the listening assistant moves a visit only for its own lead and never bypasses host safeguards.
- **An update that changes nothing emits no event; any real change emits `temari.appointment.updated.v1` carrying `previous_starts_at` equal to `starts_at` when the time did not move** — consumers see edits without noise and can tell whether the visit moved.
- **`appointment.cancel` by the assistant follows the same lead-state rule as `appointment.update`** — the listening assistant cancels only a visit of a lead it may still serve.
- **`appointment.outcome` refuses an appointment with no lead (`appointment has no lead`), so `completed` keeps a non-null `lead_id`** — busy time has no visit outcome; only a lead visit can be held or missed.
- **`appointment.list` (scope `leads:read`) returns only appointments ordered by `starts_at` and `id`, filtered by overlapping range, status, lead, property or ref pair, with cursor, limit and optional metadata; items carry id, lead and property names, status, outcome, times, note, refs and timestamps** — hosts reconcile their calendar and read back visits and busy time.
- **`temari.appointment.booked.v1`, `updated.v1` and `cancelled.v1` carry nullable `lead_id` and `property_id`; `updated.v1` adds `starts_at`, `ends_at` and `previous_starts_at`; `completed.v1` carries `property_id` and a non-null `lead_id`** — consumers distinguish visits from busy time, know which property a visit is for and whether its time moved.
- **A lead has at most one future scheduled appointment** — overlapping capacity must never double-book one lead.
- **A booking needs 60 minutes of notice; the assistant's `find_slots` starts two hours out** — a visit booked minutes away cannot be honored.
- **The assistant books only while the lead's assistant state is `active`** — a handoff or opt-out must not be undone by a tool call already in flight.
- **Cancelling an appointment keeps the lead stage** — a cancelled visit does not erase that the lead reached the appointment step.
- **Only a scheduled appointment occupies capacity** — a cancelled one frees the account calendar for the same time again.
- **`appointment.book` refusals carry a stable `reason` the client can show** — a human must know why a visit was refused (too soon, outside availability, slot taken…).
- **A visit [outcome](../glossary.md) is `held` or `no_show`, recorded on a started appointment by `appointment.outcome`** — only a scheduled appointment whose start time has passed can be recorded; a future, cancelled or already-recorded visit is rejected.
- **Only `api_key` and `operator` record a visit outcome** — the outcome is a human or host report, never an assistant guess.
- **A visit `done` always carries an outcome; a `done` call has none, and a non-`done` activity never does** — a report can tell how a visit ended without a second table, a call that happened needs no result, and a scheduled or cancelled visit has no result yet.
- **On `no_show` a `handoff` lead returns to `active`; `paused` and `opted_out` keep their state and the lead stage never changes** — a missed visit reopens the assistant conversation only when a human had not paused or opted the lead out, and recording an outcome is not a funnel step.
- **A `no_show` outcome triggers the assistant's `rebook` offer** — a missed visit is recoverable only if someone reaches out to book another time (see [assistant](assistant.md)).
- **`call.log` records a past call as an activity with kind `call`, status `done`, `starts_at` and `direction` (`inbound | outbound`), plus optional `duration_seconds` (1–86400), `performed_by` (1–120) and `note` (1–2000); it emits no event and changes neither lead stage nor assistant state** — a call that already happened is context for the assistant, not a scheduled visit or a funnel step.
- **A call with `duration_seconds` stores `ends_at = starts_at + duration`; without it `ends_at` stays null** — the activity keeps the known end without inventing a duration.
- **Only `api_key` and `operator` log calls; a repeated Ref pair returns the stored activity with `created: false` and stores nothing new** — the model cannot invent past calls, and a host retry stays idempotent.
- **`lead.get` returns the last 20 logged calls** — why: a host must read back what it logged.
- **No calendar sync** — Temari is the source of truth for the wedge; external calendars come after pilot feedback.

## Status transitions

Guards for each move. A move not in this table is refused.

| From | To | Command | Actor | Guard |
| --- | --- | --- | --- | --- |
| scheduled | done | `appointment.outcome` | api_key, operator | kind appointment, lead present, start time passed, outcome held or no_show |
| scheduled | scheduled | `appointment.update` | api_key, operator, assistant | kind appointment, by id or ref, at least one change; a new time or length reruns the booking checks excluding itself; `force` for api_key or operator only; assistant only while active or handoff |
| scheduled | cancelled | `appointment.cancel` | api_key, operator, assistant | kind appointment, by id or ref; assistant only while active or handoff |

`done` on a `handoff` lead with `no_show` resumes it to `active` ([assistant](assistant.md)). `call.log` writes `done` directly; it is the only other path to `done`.

## Decisions

### Availability is account-level, checked at booking

- **Problem:** a 09:00–17:00 slot in Mexico City is a different UTC window on different dates, and the account calendar must not depend on the client's local clock.
- **Choice:** the account has a default calendar and any number of named calendars: store weekday, local start/end minutes and an IANA timezone per slot; resolve the requested instant in that timezone, lock the account row and count overlapping scheduled appointments of the same calendar against its `visit_capacity` inside one transaction. Agent assignment is host business, carried in appointment metadata.
- **Keep aligned:** [availability contract](../../packages/contracts/src/commands/activity.ts), [booking handler](../../packages/core/src/commands/appointment-book.ts), [slot helper](../../packages/core/src/assistant/slots.ts).

### Known limit: DST fall-back slot

- **Problem:** on a DST fall-back night, `findOpenSlots` resolves an ambiguous wall-clock end to the later instant, so that one slot spans two real hours and may be hidden by a nearby booking. Conservative (never double-books); fix if brokers book across 01:00–03:00 on that night.
- **Choice:** keep the conservative resolution until a broker reports bookings in that window; booking still checks real instants and rejects overlaps.
- **Keep aligned:** [slot helper](../../packages/core/src/assistant/slots.ts), [booking handler](../../packages/core/src/commands/appointment-book.ts).
- **A reminder for an online meeting says `reunión en línea` or `online meeting` and adds `Entra aquí` / `Join here` with the link only when the meeting stores one** — the lead gets the link the team actually sent, never an empty promise.
