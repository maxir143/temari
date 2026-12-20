# Channel adapters (whatsapp, sms, email)

Rule: a transport lives here and the core sees neutral shapes only (D3). `inbound.accept`
stores the raw vendor payload opaquely in `inbound_records` before any mapper runs; the
neutral shape is what this package produces from it for `inbound.transform`, and that is
all onboarding, qualification and assistant code ever read.

## Inbound

`mapInboundMessage(channel, payload)` returns `{fromAddress, body, refId, transportRef?}`.
Own transports set `ref_source` = channel and `ref_id` = the provider message id; a host
sets its own ref on `message.receive`. The worker maps the stored payload and calls
`inbound.transform` with it as the `message` variant (`{channel, from_address, body,
ref_id, ref_source: channel, transport_ref?}`); `inbound.load` then resolves the lead from
the address through `leads.contacts`; no match ingests the lead first. `message.receive` is a
later step of that load path and expects a `lead_id`, so it is not the shape an adapter
produces. An inbound whose ref is already stored for the account is a retry and stores
nothing; without a ref, retry safety is the `Idempotency-Key` header.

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
message and calls `message.delivery` with the result keyed by the Temari `message_id`; the
sender id is the provider ref. A real client replaces one entry of that record; the core
does not change.

An outbound message carries the `send:<connection_id>` lane only when the route captured
at queue time has a connection. A fresh external reply has none, so its outbox row has no
lane and may be claimed at once, outside any per-connection ordering: clients must not rely
on per-connection order for that first send. That route
(`{ connection_id, address, transport_ref }`, stored per channel on the session) is also
what the worker hands the sender, so a mixed-channel lead is answered on the channel's own
connection and address.

`shortcut: fake senders are in-memory and cannot fail, wire the vendor client per channel when one ships.`
