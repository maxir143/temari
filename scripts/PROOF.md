# Private proof environment

Run the lead-attention workflow end to end without vendor accounts or real leads.
The API, worker, database, panel and OpenAI assistant are real. Twilio and the
consumer webhook are local fakes on fixed ports, so the operator's tunnels keep
pointing at the same host ports.

## Run

```bash
pnpm proof up                 # dev stack + fakes on :8026 / :8028
pnpm proof status
pnpm proof run --limit 2      # drive the fixture matrix
pnpm proof run --csv ~/matrix.csv --limit 10
pnpm proof down               # stop fakes; dev stack keeps running
```

`up` writes a gitignored `.env.dev` with dev-only overrides (`TWILIO_API_BASE`,
`WEBHOOK_ALLOW_PRIVATE=1`, a fake welcome template) and restarts the dev watchers,
because env is read at boot. It never changes `.env`, so `pnpm main` still uses
real providers and the production webhook guard.

There is no hosted model key. Put a test key in `.env.dev` as
`PROOF_BYOK_API_KEY='sk-…'` and `PROOF_MODEL='gpt-6-luna'`; `run` stores the key
with `secret.set`, binds the chat slot with `model_slot.set`, rotates the secret
with `secret.rotate` and proves the next run still replies. The key is never
printed or written to the credentials file. `scripts/smoke.sh` takes its key the
same way as `ASSISTANT_BYOK_KEY` and its model id from `ASSISTANT_MODEL`. The old
ports are unchanged:
API `:3000`, panel `:8080`, landing `:8081`, Postgres `:5432`.

Dev watcher output is appended to `$TEMARI_STAGING/state/dev.log` (mode 600).
OTP codes are printed there as `MAIL> {…}`.

## Matrix CSV

The first row is the header. Defaults map `name`, `phone`, `email`, `zona`,
`presupuesto`; override with `--csv` plus a mapping via `PROOF_CSV_MAPPING` if
your file uses other headers:

```json
{"name":"nombre","phones":["celular"],"emails":["correo"],"attributes":["zona"]}
```

Phones must resolve to E164 with the account country (MX). Use reserved `555`
numbers so no real person receives a message. The driver takes the first
`--limit` leads that have a phone.

## What one run proves

1. OTP signup and a panel session through `/v1/commands/*`.
2. Twilio connection, availability, and a signed Standard Webhooks subscription.
3. CSV import through `inbound.accept` → mapping → `lead.ingested` → first
   contact template in the fake Twilio log.
4. Three signed inbound replies per lead → real `gpt-6-luna` model calls →
   assistant messages to the fake Twilio endpoint, with the per-lead lease
   released after each run.
5. `lead.handoff` from the panel session: no model call while handed off, a human
   reply still goes out, `lead.assistant_resume` re-engages the assistant.
6. `appointment.book` appears in `lead.get.appointments` and the lead stage is
   `appointment`.
7. A Google Ads lead with no contact becomes `inbound.blocked` and the signed
   `temari.inbound.blocked.v1` delivery reaches the fake receiver — the
   "something went wrong" notification path.

Each run creates a fresh account and Twilio subaccount SID, so re-runs never
collide with earlier data. Results print as a summary; the one-time API key,
session cookie and webhook secret go to `$TEMARI_STAGING/state/proof-creds.json`
(mode 600), never to stdout.

## Watch it in the panel

Open `http://localhost:8080/`, log in with the email from the run summary and
read the OTP from `dev.log`. In the inbox you can see the imported leads, the
conversation timeline, the assistant/handoff badge and the appointment. At
`/ajustes` the Twilio and webhook connections are real rows in this proof
account; the webhook secret is only in the credentials file. The new
**Asistente** tab shows the stored key's last4, version and rotation time and
can rotate or remove it — never the key itself.

## Limits

- Meta, Gmail, Outlook and a real Google Ads account are not exercised here.
  Their adapters remain fixture-covered until the provider apps exist.
- The model output is nondeterministic: after resume the assistant may reply or
  hand back to a human. Both are reported; the fact being proved is that a new
  model run happens only after resume.
- The fake Twilio and webhook logs accumulate across runs. The driver reports
  only deliveries made during the current run.
- `pnpm main` still owns the same ports. Stop the proof fakes and use the normal
  mode switch before staging work; the dev mode marker is kept while proof runs
  so the deploy cron does not steal the ports.
