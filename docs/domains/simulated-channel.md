# Simulated channel

Terms are defined in [glossary](../glossary.md).

## Purpose

The simulator lets an operator reply **as the lead** through a protected panel page, so the real
seller inbox and the assistant can be exercised end to end without a vendor account. The operator
picks a lead, reads the shared transcript, and submits an inbound message; the assistant answers
through its normal channels.

## Rules

- **`simulated` is a connection source, not a product flag** — it uses `connection.create` and
  `connection.list` like any other source, and the command pipeline is unchanged.
- **At most one active simulated connection per account** — a partial unique index on active
  simulated rows is the source of truth; concurrent creates and replies that pick any active
  connection would otherwise split one conversation across two ids. `connection.create` returns
  the existing id on conflict.
- **Only reserved identities are accepted** — an email on the reserved `@example.com` domain,
  or an MX phone `+52 55 5555 xxxx` on a lead in an MX account. A lead with no matching reserved
  contact is refused; phone contacts require an MX account.
- **Known limit: a simulated row written during a failed deploy's health window breaks
  `connection.list` on the restored older build** — rollback keeps the database but restores the
  old output schema, which rejects `simulated`; disabling the row does not help. Fix forward by
  redeploying a build that accepts `simulated`. Accepted because the window is one-time: later
  rollbacks target builds that already accept it, and deploys are single-instance.
- **Every inbound goes through `message.receive_simulated`** — it is a normal command, deduped and
  written in the open conversation, so assistant and human messages share one transcript.
- **The operator only supplies a body and a channel** — the command derives the conversation from
  the lead's reserved contact and the account's simulated connection.
- **No Twilio or mailbox emulation** — a fake vendor webhook would need credentials, signature
  checks and a provider-shaped payload, and would make test traffic indistinguishable from real
  deliveries. The command enters core at the same neutral boundary a webhook reaches after mapping.
- **Production-safe rule: the gate is the reserved identity, not an environment** — the page stays
  behind panel authentication and uses the same account scoping as every other command, so a
  deployed build cannot read or write other tenants' leads.

## Decisions

### Test contact, not test mode

- **Problem:** a simulator reachable only in development proves nothing about the deployed path,
  while a global debug flag could be left on in production.
- **Choice:** keep the page and command available in every build, and accept only identities that
  can never belong to a real lead.
- **Keep aligned:** [panel simulator](../../apps/panel/src/pages/SimulatorPage.tsx),
  [receive command](../../packages/contracts/src/commands/message.ts).
