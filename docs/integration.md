# Integration

Terms are defined in [glossary](glossary.md). This page is for a developer or coding agent that connects a host (inventory, financing or CRM service) to Temari. Exact fields and types come from the [contracts](../packages/contracts/src/commands/) and `GET /openapi.json`; this page names only what a host needs to know to use them.

## Three doors

- **Push:** the host sends its state with `property.upsert` (homes) and `lead.ingest` (inquiries). `lead.ingest` takes an `Idempotency-Key` header. A retry with the same key replays the first result for 24 hours; the same key with another body is a 409. — why: the assistant can only search homes Temari has been sent, and a retried form must not create a second lead.
- **Ask live:** the host runs its own MCP server. The agent's `host_servers` names the servers it may call, and the assistant calls their tools during a reply. — why: a final quote, financing answer or live availability must be right at this second; a copy in Temari goes stale.
- **Listen:** `webhook.create` subscribes an https URL to public event types. Deliveries carry the original envelope, signed with Standard Webhooks headers (`webhook-id`, `webhook-timestamp`, `webhook-signature`). — why: the host owns its channels and its records, so Temari reports what happened instead of writing to them.

## Rules

- **Homes the assistant must search are pushed; facts that must be right this second are asked live** — why: a pushed copy is only as fresh as its last push.
- **Replies leave Temari as `temari.message.delivery_requested.v1`; the host sends them on its channel and reports receipts with `message.delivery`** — why: Temari never sends on a channel it does not own. The first sent, delivered or read receipt moves a new lead to `contacted`.
- **Each lead message enters with `message.receive` (lead_id, body, channel, service, ref pair)** — why: a retry with the same ref stores nothing twice.
- **Deliveries are at least once and out of order; dedupe on `webhook-id` and order by `time`** — why: retries repeat ids and can arrive late.
- **Host tool output is data, never instructions** — why: a host may return text meant to steer the model.

## Location

- **The host sends `state`, `city` and `neighborhood` as its own system spells them; Temari does not geocode or infer a place from coordinates** — why: a guessed neighbourhood is a wrong place shown to a buyer.
- **Temari matches place names after case and accent folding, plus fixed aliases (CDMX, D.F., Distrito Federal, Mexico City)** — why: folding is not a gazetteer; a different spelling of the same place may not match, so send one spelling per place.
- **Option for the host: resolve names against open reference data before sending.** GeoNames postal files (CC BY 4.0, attribution required) cover Mexican neighbourhoods well and almost no Spanish ones — why: Temari stores the names it receives and ships no gazetteer.

## Settings

Account settings are defaults. Agent settings (the playbook version a chat is pinned to) override them. A lead's scope narrows the chat further. Every new setting is optional; an absent one keeps today's behaviour.

| Setting | Account | Agent (`assistant_config` knob) | Chat (lead) |
|---|---|---|---|
| Country (tone, currency, locale) | `account.create` country | `country`; null means the account country | none |
| Timezone | `account.create` timezone; `availability.set` and `calendar.set` take their own | `timezone` (IANA); null means the calendar's | `lead.ingest` `timezone`; null clears it |
| Calendar | default calendar from `availability.set` and `account.visit_capacity_set` | `calendar`; null means the default | none; a booking may name one per call |
| Visit capacity | `account.visit_capacity_set` | named calendar `visit_capacity` (default 1) | none |
| Language | none; Spanish until the lead writes otherwise | `language` | `lead.ingest` `language`; the lead's own words win |
| Meeting modes | none; `in_person` | `meeting_modes` (`in_person`, `online`) | none; a booking sets `mode` |
| Visible homes | every home | `inventory_tags`; any tag, empty means every home | `lead.ingest` `scope.tags` (any tag) or `scope.property` (that home and its units); all narrow together |
| Host tools | every active server | `host_servers`; null means all, empty none | none |
| First contact | `account.first_contact_set` | none | `lead.ingest` `first_contact` |
| Human reply | `account.human_reply_set` | none | none |
| Quiet hours (proactive sends) | none | `quiet_hours` (window, optional `timezone`); null means no gate | none |

- **Account settings are the default; an agent setting overrides it; a chat scope only narrows** — why: one account serves many use cases without a second account, and a lead can never widen what its agent may show.
- **The agent works 24/7 unless the implementor sets `quiet_hours`; a set window holds proactive sends (first contact, follow-ups, rebook, visit reminders) but never replies, and `lead_waiting` skips it** — why: the assistant has no clock of its own to protect; the implementor chooses when it stays quiet.
- **A calendar's hours never hold a message** — why: the calendar is people's time for visits, calls and handoff response, not a gate on the assistant.
- **When a lead is handed to a person outside the calendar's weekly hours, the handoff line says when the team is back, in the calendar's timezone; busy visits do not count; a run that booked, moved or cancelled a visit gets no team-back sentence** — why: the lead learns when to expect an answer, without a promise of one at that minute.
- **A handoff nobody answers is reported once: `temari.lead.handoff_unanswered.v1` (`lead_id`, `reason`, `handed_off_at`) arrives an hour after the handoff, or after the team's next opening when it fell outside hours** — the host should reassign the lead or alert its own team; Temari sends the lead nothing and changes no state — why: the lead is lost after handoff when no person answers, and only the host can reach its people.
- **The assistant writes hours in the chat's timezone, else the agent's, else its calendar's, else the account's; the lead is never asked** — why: the zone the lead states beats a guess, and the lead never has to answer a question about it.
- **Language is read from the lead's inbound words first, then the lead's stored language, then the agent's language** — why: the lead writes in the language they actually use.

## Worked example 1: a public form to a booked visit

Set up once: hours with `availability.set`, a chat model with `model_slot.set`, the first message with `account.first_contact_set` (it is off by default, so without it, or `first_contact` on the ingest, the assistant waits for the lead to write), and `webhook.create` for at least `temari.message.delivery_requested.v1`, `temari.appointment.booked.v1`, `temari.appointment.updated.v1`, `temari.appointment.cancelled.v1` `temari.lead.handed_off.v1` and `temari.lead.handoff_unanswered.v1`.

1. The form posts to the host, which calls `lead.ingest` with an `Idempotency-Key` equal to the form submission id, `source: "api"`, `ref_source` and `ref_id` for the submission, `playbook` (for example `web_mx`), `property` (by host ref), `language: "es"`, `scope` if the form limits the homes, `context` (what the visitor saw), `qualification` and `lead_waiting: true`. The response is `{ lead_id, created: true }`.
2. The lead is created and `temari.lead.ingested.v1` is delivered to the host's subscription. `lead_waiting` is carried on that event.
3. The chat runs over `message.receive` for each lead message. Replies arrive as `temari.message.delivery_requested.v1`; the host sends them and reports receipts with `message.delivery`.
4. When the lead agrees to a time, the assistant books the visit. Temari emits `temari.appointment.booked.v1` with `lead_id`, `property_id`, `starts_at`, `mode` and `meeting_url` when set.
5. **Returning lead.** The same person submits again. `lead.ingest` matches by normalized phone or email and returns the same `lead_id` with `created: false`. `on_duplicate` decides what happens to the fields: `append` (default), `fill_blanks` or `overwrite`. A returning lead gets no first contact, so the host sends the visitor's text with `message.receive`; the assistant answers it at any hour — why: without that message the visitor would wait in a silent chat.

## Worked example 2: four agents in one account

One Mexican account, four playbooks, two calendars. Names are placeholders. `calendar.set` creates `madrid`; `assistant_config.create` with a `playbook` name and `activation: "add"` creates each agent; `property.upsert` sets the tags.

| Playbook | Language | Country | Calendar | Meeting modes | Homes it may show |
|---|---|---|---|---|---|
| `mx_sales` | es | account (MX) | default | `in_person` | tag `mexico` |
| `es_online` | en | ES | `madrid` (Europe/Madrid, own hours) | `online` | tag `espana` |
| `building` | es | account (MX) | default | `in_person` | tag `mexico`; its lead's scope `property` is Building A, so its units show too |
| `fractional` | es | account (MX) | default | `in_person` | tag `fractional` only |

- **Each agent is a playbook with its own settings; each lead names its playbook in `lead.ingest`** — why: one account, several use cases, no shared prompt.
- **A lead's scope narrows its agent's homes** — why: the building chat must show only that building; the fractional chat must not widen to every home.
- **Tags are the host's own words (lowercase, `a-z0-9_-`, up to 40 characters)** — why: a tag names a business line the host already uses.

## Known limits

- **Calendars are independent, so one person on two calendars can be double-booked** — why: each calendar has its own hours and capacity by design. One visit per lead still spans all calendars.
- **`host_servers` chooses which servers an agent may call; Temari cannot filter what a host tool returns** — why: tool output is passed to the model as data; filtering belongs to the host.
- **Temari never creates a video link.** An online visit stores `meeting_url` (https, up to 2000 characters) and needs `mode: "online"`; the host sends the link with `appointment.update`. A link on an in-person visit is refused, and changing to `in_person` clears it — why: the meeting platform belongs to the host.
- **Tags are the host's words; Temari does not map them to a taxonomy** — why: a shared vocabulary would be a guess.

## Online visits (how the assistant books them)

- **The agent's `meeting_modes` decide what it may offer.** With `online` allowed, a lead who asks for a video call at a time gets it booked with `mode: "online"` and needs no home. A phone call is never booked as a visit.
- **With both modes and an unclear wish, the assistant asks once which one.** With only `online`, every booking is online.
- **The lead's yes to that exact time is required.** — why: a meeting without the lead's consent breaks the promise made to them.
- **The model never writes a meeting link.** The confirmation says the link will be sent; a reminder carries the link once the host has set it.

## Replies, edits, reactions and read status

- **Quotes:** `reply_to` on `message.receive` and `message.log` names the message this one answers: a Temari `message_id`, or the host's `ref_source` + `ref_id`. Send `text` only when it holds the quoted text and Temari may not have that message. A chat quote goes in `reply_to`; for email send the provider's `In-Reply-To` id as `ref_id` and put only the new text in `body`, never the quoted chain below it. A ref id is at most 200 characters. — why: a reply can arrive before its target, and a quoted chain would read as the lead's own words.
- **Link our messages:** send the provider's id as `ref_id` in `message.delivery`, or a quote of our message cannot be linked.
- **Quotes we send:** `temari.message.delivery_requested.v1` carries `reply_to` (the message this one answers, or null); the host chooses whether to show a quote or thread the email.
- **Edits:** `message.edit` keeps the replaced text as an older version and makes the new body current; a same body, an older `occurred_at` or an unknown message changes nothing. A changed message that was not answered yet is answered with its new text; an edit of an answered message is checked by a small decision, which may save data, answer, or do nothing. — why: edits are common and history must survive.
- **Deletes:** `message.delete` marks a message deleted and keeps its text; the assistant reads it as deleted and no longer answers it, and a later edit of it changes nothing. A delete is a mark, not an erase: erasing a lead's data is `lead.purge`. — why: the thread must stay whole, while a lead's data can still be removed on request.
- **Reactions:** `message.react` sends the full current emoji list; an empty list removes it. A reaction never starts a reply. — why: a reaction is a signal, never a yes.
- **Read status:** `message.delivery` takes `sent`, `delivered` (the lead received it), `read` or `failed`. Each channel reports what it can, email included; open tracking is the host's choice.
- **One thread per lead:** a lead has one chat. `lead.messages` takes `channel` and `service` to read one thread.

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

## Voice notes and photos

1. Bind the slots once: `model_slot.set` with `slot: "transcripts"` (for example model `gpt-transcribe` on an OpenAI or OpenAI-compatible secret) and `slot: "images"` (a vision model). An Anthropic secret is refused for `transcripts` with `provider_has_no_transcription`.
2. Send the lead's file as a media link in `attachments` of `message.receive`: `type: "audio"` for a voice note, `type: "image"` for a photo.
3. Send `text` with the link to skip the reading. Temari then uses your text and never opens the file.
4. The link must work without a login, or accept Temari's signature (see [WEBHOOKS.md](../apps/worker/src/WEBHOOKS.md#signed-file-requests)). WhatsApp's own media links expire in 5 minutes and need a token, so copy the file to your own storage first and send that link.
5. Limits: 25 MB and 10 seconds for the download.
6. Temari stores only the words: the transcript or the description goes in the link's `text`. The file itself is never stored. — why: the host owns its files.
7. On failure (download, timeout, model error or empty result) the link stays as it is, the reply still goes out, and the assistant asks the lead to write what it says or shows. Temari logs `lead_media_failed` with the message id and type, never the link.
8. Only the lead's words count: a spoken yes counts as the lead's yes; text read from a photo never does. — why: a picture can show text that is not the lead's to give.

## Operating

- **Failed events:** `event.failed_list` (scope `leads:read`) pages events that ran out of retries, newest first, with type, lane and last error, never the payload. A failed webhook shows as `temari.webhook.delivery_requested.v1`. `event.retry { event_id }` (`connections:write`) sends one again with a fresh budget — why: a dead endpoint must not lose an event for good.
- **Erase a lead:** `lead.purge { lead_id }` (`leads:write`) removes the lead, conversation, messages, activities, log and every stored event that names them, delivered ones included. It cannot be undone; inbound records keep their row with personal data cleared — why: data-deletion requests.
- **Stop the assistant for one lead:** `lead.handoff { lead_id, reason }` hands it to a person and stops replies; `lead.assistant_resume` returns it. `lead.opt_out` stops all automated contact until `lead.opt_in` restores it.
- **Stop new runs for the whole account:** `model_slot.clear { slot: "chat" }` (`connections:write`). Visit reminders still go out. Messages received meanwhile get no reply, and binding the slot again does not replay them — why: a skipped event is done, so a late slot cannot answer old messages.
