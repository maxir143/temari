# Channel adapters (whatsapp, sms, email)

Rule: a transport lives here and the core sees neutral shapes only (D3) — the vendor
payload's field names never reach `packages/core`.

## Inbound

`mapInboundMessage(channel, payload)` returns `{fromAddress, body, transportMessageId, transportRef?}`.
The worker wraps it into the `message.receive` neutral shape and `inbound.load` resolves
the lead from the address through `leads.contacts`; no match ingests the lead first.

Payloads are deliberately simple JSON, not vendor webhooks:

| channel | payload |
| --- | --- |
| whatsapp | `{ from, text: { body }, id, conversation_id? }` |
| sms | `{ From, Body, MessageSid }` (Twilio field names) |
| email | `{ from, text, message_id, thread_id? }` |

A payload that does not parse blocks its inbound record with the reason; `inbound.replay`
runs it again once the payload or the mapper is fixed.

## Outbound

`createFakeSenders()` is the only sender set that ships: deterministic ids
(`test-<channel>-<message_id>`), no HTTP, no credentials. The worker delivers a `queued`
message on the `send:<connection_id>` lane and calls `message.delivery` with the result.
A real client replaces one entry of that record; the core does not change.

`shortcut: fake senders are in-memory and cannot fail, wire the vendor client per channel when one ships.`
