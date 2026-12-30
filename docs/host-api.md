# Host API

Terms are defined in [glossary](glossary.md). This page is for the host: what it sends to Temari, what it gets back, and what it owns. Exact fields come from the [contracts](../packages/contracts/src/commands/) and `GET /openapi.json`. Event fields live in [WEBHOOKS.md](../apps/worker/src/WEBHOOKS.md) only. For the use case steps, see [integration](integration.md).

What the host sends to Temari, and what Temari sends back:

```mermaid
flowchart LR
  Host -->|"commands and MCP calls"| Temari
  Temari -->|"signed webhook events"| Host
```

## Calls

- **Route** — `POST /v1/commands/<name>` with `Authorization: Bearer tmr_...`, `Content-Type: application/json`. Commands share this one route ([app.ts](../apps/api/src/app.ts)).
- **Retry key** — `Idempotency-Key` is optional. The same key with the same body replays the first result for 24 hours; the same key with another body is a 409 ([pipeline.ts](../packages/core/src/pipeline.ts)).
- **MCP** — `/v1/mcp` takes an account `tmr_` key only. The operator key is refused there ([app.ts](../apps/api/src/app.ts)).
- **Operator key** — it can act on any account with the `X-Account` header.

The bodies below are minimal. `lead_id` in `message.receive` and `message_id` in `message.delivery` come from an earlier call or event.

`property.upsert` — inventory with place names and media links:

```json
{
  "ref_source": "host",
  "ref_id": "prop-3b",
  "kind": "unit",
  "name": "Departamento Polanco 3B",
  "active": true,
  "location": {
    "state": "Ciudad de México",
    "city": "Ciudad de México",
    "neighborhood": "Polanco"
  },
  "media": [
    {
      "type": "video",
      "url": "https://cdn.example.com/polanco-3b.mp4",
      "text": "Recorrido del departamento"
    }
  ]
}
```

`lead.ingest` — a lead inquiry, anchored to the property by host ref:

```json
{
  "ref_source": "host",
  "ref_id": "lead-1042",
  "name": "Laura Martínez",
  "contacts": [{ "kind": "phone", "value": "+525512345678" }],
  "source": "whatsapp",
  "property": { "ref_source": "host", "ref_id": "prop-3b" },
  "context": "Pregunta por el departamento de Polanco del anuncio."
}
```

`message.receive` — an inbound message on the host's channel:

```json
{
  "lead_id": "0197e3a1-2b3c-7d4e-8f5a-6b7c8d9e0f11",
  "channel": "chat",
  "service": "whatsapp",
  "body": "Hola, ¿sigue disponible el departamento de Polanco?",
  "ref_source": "host",
  "ref_id": "msg-5501",
  "lead_address": "+525512345678",
  "transport_ref": "wamid.HBgLNTI1NTEyMzQ1Njc4"
}
```

`message.typing` — the lead is typing, recording or stopped:

```json
{
  "lead_id": "0197e3a1-2b3c-7d4e-8f5a-6b7c8d9e0f11",
  "state": "typing"
}
```

`message.delivery` — the host's receipt for an outbound message:

```json
{
  "message_id": "0197e3a1-2b3c-7d4e-8f5a-6b7c8d9e0f12",
  "status": "sent"
}
```

`message.react` — the lead's full current emoji list on a stored message; an empty list removes it:

```json
{
  "ref_source": "host",
  "ref_id": "msg-5501",
  "emojis": ["👍"]
}
```

## Messages in

- **One call per lead message** — send `message.receive` with the lead, channel, service and ref pair. A retry with the same ref stores nothing twice.
- **Quotes** — `reply_to` names the message this one answers: a Temari `message_id`, the host's `ref_source` and `ref_id`, or `text`. Send `text` only when it holds the quoted text and Temari may not have that message. A ref id is at most 200 characters. — why: a reply can arrive before its target; an unknown target is stored, never refused.
- **Email quotes** — send the provider's `In-Reply-To` id as `ref_id` and only the new text in `body`. Never send the quoted chain below it. — why: a quoted chain would read as the lead's own words.
- **Edits** — `message.edit` keeps the replaced text as a version and makes the new body current. A same body, an older `occurred_at` or an unknown message changes nothing. An edit of a message not answered yet is answered with its new text. An edit of an answered message goes through a small decision that may save a fact, answer, or do nothing. — why: edits are common and history must survive.
- **Deletes** — `message.delete` marks a message deleted and keeps its text. The assistant no longer answers it, and a later edit of it changes nothing. A delete is a mark, not an erase: erasing a lead's data is `lead.purge`. — why: the thread stays whole, while a lead's data can still be removed on request.
- **Reactions** — `message.react` sends the full current emoji list; an empty list removes it. A reaction never starts a reply. — why: a reaction is a signal, never a yes.
- **Typing** — optional. A signal lasts 10 seconds, so repeat it while the lead writes. Send `stopped` when they stop. Never send `stopped` before the lead's message: `message.receive` clears the signal itself, and an early `stopped` can release a held reply.
- **One thread per lead** — a lead has one chat. `lead.messages` takes `channel` and `service` to read one thread.

```json
{
  "lead_id": "0197e3a1-2b3c-7d4e-8f5a-6b7c8d9e0f11",
  "channel": "chat",
  "service": "whatsapp",
  "body": "Sí, ese mismo",
  "ref_source": "host",
  "ref_id": "msg-5514",
  "reply_to": { "ref_source": "host", "ref_id": "msg-5501" }
}
```

## Messages out

How a reply leaves Temari and comes back as a receipt:

```mermaid
sequenceDiagram
  participant Temari
  participant Host
  participant Lead
  Temari->>Host: delivery requested (body, channel, category)
  Host->>Lead: sends on its own channel
  Host->>Temari: message.delivery (sent, delivered, read or failed)
```

- **Temari never sends.** A reply is stored as `queued` and sent as `temari.message.delivery_requested.v1`. The host picks its template from `category`, sends, then reports with `message.delivery`.
- **Receipts** — `sent`, `delivered` (the lead received it), `read` or `failed`. Each channel reports what it can, email included; open tracking is the host's choice. Send the provider's id as `ref_id` in `message.delivery`, or a quote of our message cannot be linked.
- **Quotes we send** — `temari.message.delivery_requested.v1` carries `reply_to` (the message this one answers, or null). The host chooses whether to show a quote or thread the email.
- **Withheld** — when the send window is closed, nothing is stored. The host gets `temari.message.withheld.v1` and may deliver the text itself, or ignore it.
- **Status order** — the status only moves forward, and `failed` is final. The first `sent`, `delivered` or `read` moves a new lead to `contacted`.

## Human reply and the assistant

- A human reply (`message.reply` or `message.send_email` by an `api_key` or `operator`) hands an active lead to a person. The event reason is `human replied` ([human-send-policy.ts](../packages/core/src/commands/human-send-policy.ts)).
- The account setting `human_reply` decides this. `stop_assistant` (default) hands over. `require_stop` refuses the send with `assistant_active` until a person stops the assistant first.
- `lead.assistant_resume` gives the lead back to the assistant. An unanswered newest inbound gets one reply.
- `message.log`, `message.delivery` and `message.receive` never stop the assistant.

## Voice notes and photos

- **Bind the slots once** — `model_slot.set` with `slot: "transcripts"` (for example `gpt-transcribe` on an OpenAI or OpenAI-compatible secret) and `slot: "images"` (a vision model). An Anthropic secret is refused for `transcripts` with `provider_has_no_transcription`. Without a bound chat slot, the worker skips the run.
- **Send the file as a link** — in `attachments` of `message.receive`: `type: "audio"` for a voice note, `type: "image"` for a photo.
- **Send `text` to skip the reading** — Temari then uses your text and never opens the file.
- **The link must open without a login**, or accept Temari's signature ([WEBHOOKS.md](../apps/worker/src/WEBHOOKS.md#signed-file-requests)). WhatsApp's own media links expire in 5 minutes and need a token, so copy the file to your own storage first and send that link.
- **Limits** — 25 MB and 10 seconds for the download.
- **Only the words are stored**, in the link's `text`: the transcript or the description. The file itself is never stored. — why: the host owns its files.
- **On failure** (download, timeout, model error or empty result) the link stays as it is, the reply still goes out, and the assistant asks the lead to write or show what it says. Temari logs `lead_media_failed` with the message id and type, never the link.
- **Only the lead's words count** — a spoken yes counts as the lead's yes; text read from a photo never does. — why: a picture can show text that is not the lead's to give.

## Events the host receives

Each name below is a public event. Field lists are in [WEBHOOKS.md](../apps/worker/src/WEBHOOKS.md).

- `temari.lead.ingested.v1` — a new lead arrived. `temari.lead.reinquired.v1` — a known lead came in again.
- `temari.message.delivery_requested.v1` — send this reply on the host's channel.
- `temari.message.withheld.v1` — the send window closed; nothing was stored.
- `temari.message.edited.v1` — a stored message changed text. Read the versions with `lead.messages`.
- `temari.lead.handed_off.v1` — a person owns the lead now. `repeat: true` marks a second alert on a lead already in handoff. `open_questions` lists the questions this handoff delivered, oldest first; empty when none.
- `temari.lead.handoff_unanswered.v1` — nobody answered a handoff within an hour.
- `temari.appointment.booked.v1`, `updated.v1`, `cancelled.v1`, `completed.v1` — mirror visits and busy time in the host calendar. Busy time has no lead.

## Host duties

- **Channels** — the host owns every channel. It delivers every `delivery_requested` message and reports receipts.
- **Consent** — the host holds the legal basis before it calls Temari. Temari stores no consent. An opt-out is a send rule only.
- **Media** — the host owns its files and serves the https links it sends.
- **Calendar** — the host owns its calendar. `appointment.book` accepts `force: true` (`api_key` and `operator` only) to record a visit the host already agreed outside availability, capacity, notice, past-time and one-visit checks. A booking with no lead is busy time and needs `force`.
- **Webhooks** — verify signatures per Standard Webhooks. See [WEBHOOKS.md](../apps/worker/src/WEBHOOKS.md).
- **Example** — a runnable local host (Node 24, no dependencies) lives in [examples/host](../examples/host/README.md).
