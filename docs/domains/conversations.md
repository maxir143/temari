# Conversations

Terms are defined in [glossary](../glossary.md).

## Rules

- **WhatsApp, SMS and email share one conversations module** — a lead can switch channels, and one `canSend` gate plus one fenced per-lead [assistant lease](assistant.md) must decide every automated reply.
- **A Conversation is unique per channel, address and connection, and an address belongs to one lead** — contacts are unique per account and value, so the key identifies one lead without repeating it.
- **A Message is deduplicated by provider id inside its conversation** — a provider retry must not store the same inbound twice.
- **canSend checks in order: opted-out state, trashed lead for automated sends, pending intent for automated sends, paused or handoff for automated sends, then the WhatsApp window and template rule** — the first failing check gives one predictable refusal, and a human is not blocked by an intent or a discarded stage meant for the assistant.
- **An opt-out keyword is an intent, not an opt-out** — the lead may be confirming a request, so only a human or the agent executes `lead.opt_out`.
- **While an intent is open, automated sends stop and human sends continue** — silence must be safe without losing the ability to resolve the request.
- **`assistantState: opted_out` blocks every send until a human runs `lead.opt_in`** — a final opt-out is a lead-level fact, not a per-channel setting.
- **`lead.opt_in` moves `opted_out → active` only, accepts user and api_key actors only, and requires a reason** — reversing an opt-out is legal exposure in both markets; the reason records the lead's renewed consent.
- **`lead.opt_out_resolve` accepts user and api_key actors only** — dismissing an opt-out request is a human decision, the assistant must not clear it.
- **A WhatsApp reply outside 24 hours needs an approved template** — the window is Twilio's customer-service rule, not our own timer.
- **Only one dispatch claim may move a message from `queued` to `sending`** — two workers must never send the same message.
- **A message already in `sending` is never resent automatically** — a crash after the provider call is ambiguous; a duplicate is worse than a missing reply.
- **A send is retried automatically only when the provider answered 429, or 503 for Twilio, or when an email OAuth token refresh failed retryably (such as a 503)** — those prove the message was not accepted (Twilio documents 503 as not completed; Gmail and Graph do not; the refresh runs before any provider call, so no message exists yet); a network error, a timeout or any other 5xx on the send may hide an accepted message, so it stays `sending` until a human checks the provider and runs `message.retry`.
- **A provider HTTP call that sends a message times out after 60 seconds, and a timeout, including one that aborts the response body after the headers arrived, counts as an ambiguous send; an Outlook 2xx status alone confirms acceptance, since Graph sends no body** — the request may have left before the abort; it stays `sending`, never requeued, and the 60-second cap, which also bounds the email OAuth token refresh before the send, keeps an earlier attempt from running past the retry gate.
- **`message.retry` is accepted only after the message has been `sending` for 5 minutes since dispatch** — with the 60-second cap no earlier attempt can still run or overwrite the retry's state; an earlier retry could submit the message twice.
- **`message.retry` is refused, with no write, when the message's connection is not active** — a requeued message on a disabled connection would never be sent or failed; it stays `sending` until the broker reconnects.
- **A queued outbound message whose connection is disabled is failed with `connection_disabled`** — nothing will send it and no operator action can recover a silent `queued` row; the failure applies only while the row is still `queued`, so a dispatch that won the race keeps its status; only the provider that owns the connection's source fails it, because Gmail and Outlook share the email channel.
- **A provider answers an ambiguous send with an explicit result, never inferred from a later status reload** — a concurrent `message.retry` or status write could hide the ambiguity and make the lane record a success.
- **One fenced per-lead [assistant lease](assistant.md) keeps one reply in flight across channels** — the run spans a model call, so a row lock would block its own commands; a busy claim retries later.
- **A mailbox poll stores only messages from known lead senders** — an inbox also holds unrelated private mail that must never become a lead record.
- **A mailbox lease is bounded and every cursor write is fenced by owner and expected cursor** — two workers must not read or advance the same inbox.
- **A provider cursor reset skips the gap and backfills later** — Gmail history expiry and Graph 410 leave no replayable changes, so a cursor from now beats a stale or duplicated poll.
- **Provider errors are reduced to a status and numeric code before they are stored or logged** — Twilio, Gmail and Graph error text can echo tokens, numbers and addresses.
- **One Twilio subaccount belongs to one Account** — the connection is the tenant boundary for senders, credentials and sender registration.

## Decisions

### One module, many adapters

- **Problem:** WhatsApp, SMS and email arrive through different vendors but answer the same lead.
- **Choice:** keep conversations, messages, policy and the assistant lease in core; let adapters only translate vendor payloads.
- **Keep aligned:** [conversation helper](../../packages/core/src/conversations/conversation.ts), [policy](../../packages/core/src/conversations/policy.ts), [Twilio adapter](../../packages/adapters/src/twilio/webhook.ts), [mailbox poller](../../apps/worker/src/mailbox.ts).

### Opt-out is an intent until acted on

- **Problem:** `BAJA` in a reply is ambiguous between a request and a final decision, and an assistant must not answer it on its own.
- **Choice:** the inbound detector only stamps `opt_out_requested_at` and emits `temari.lead.opt_out_requested.v1`; `lead.opt_out` or `lead.opt_out_resolve` closes the intent.
- **Keep aligned:** [detector](../../packages/core/src/conversations/policy.ts), [receive handler](../../packages/core/src/commands/message-receive.ts), [opt-out commands](../../packages/core/src/commands/lead-opt-out.ts).

### Opt-out is reversible only by a human

- **Problem:** a final opt-out blocks every send, but a lead who contacts us again may renew consent; an assistant must not reverse its own opt-out.
- **Choice:** `lead.opt_in` moves `opted_out` to `active` with a required reason and only for user or api_key actors; `lead.opt_out_resolve` uses the same actor restriction.
- **Keep aligned:** [opt-in contract](../../packages/contracts/src/commands/lead-opt-out.ts), [opt-in handler](../../packages/core/src/commands/lead-opt-in.ts), [opt-out resolve handler](../../packages/core/src/commands/lead-opt-out-resolve.ts).

### At-most-once send

- **Problem:** a worker can crash between the provider call and the status write, and an automatic retry would duplicate a message to the lead.
- **Choice:** `message.dispatch` claims the row once, `sending` is terminal for automatic retries (the only automatic `sending → queued` cases are a provider 429, a Twilio 503, and an email OAuth token refresh that failed retryably before any provider call), and a human who confirms the provider did not deliver the message runs `message.retry` to requeue it and emit `temari.message.outbound_requested.v1` for dispatch.
- **Keep aligned:** [dispatch handler](../../packages/core/src/commands/message-dispatch.ts), [outbound pipeline](../../apps/worker/src/outbound.ts), [provider subscribers](../../apps/worker/src/channels.ts), [retry handler](../../packages/core/src/commands/message-retry.ts).

### One outbound pipeline

- **Problem:** Twilio, Gmail and Outlook repeated parse, tenant scope, dispatch, failure and status writes. A fix in one path could miss the others.
- **Choice:** `createOutboundSender` owns the common path; a provider only loads its connection, sends through its adapter and translates vendor errors through `ops`.
- **Keep aligned:** [pipeline](../../apps/worker/src/outbound.ts), [providers](../../apps/worker/src/channels.ts).

### Leased mailbox, fenced cursor

- **Problem:** two workers polling one broker inbox would both see the same mail and could roll the cursor backwards.
- **Choice:** claim a bounded lease in one statement and commit the cursor only while the lease and the expected cursor still match.
- **Keep aligned:** [lease command](../../packages/core/src/commands/connection-lease-mailbox.ts), [cursor command](../../packages/core/src/commands/connection-set-cursor.ts), [poller](../../apps/worker/src/mailbox.ts).

### Known limit: cursor resets skip the gap

- **Problem:** Gmail answers 404 for expired history and Graph answers 410 for an expired delta cursor; the changes since our cursor are no longer available.
- **Choice:** reset to the current Gmail historyId or to now for Graph, log only the event, and leave that window unimported; backfill with a date-filtered messages list later.
- **Keep aligned:** [Gmail poller](../../apps/worker/src/mailbox.ts), [Gmail expiry](../../packages/adapters/src/gmail/api.ts), [Graph expiry](../../packages/adapters/src/outlook/api.ts).

### Subaccount per Account

- **Problem:** a broker's number and sender registration must be attributable to one tenant, while Temari owns the platform relationship.
- **Choice:** store one encrypted Twilio connection per Account with an external subaccount id; the command takes credentials instead of provisioning them.
- **Keep aligned:** [connection contract](../../packages/contracts/src/commands/connection.ts), [connect handler](../../packages/core/src/commands/connection-connect-twilio.ts), [send adapter](../../packages/adapters/src/twilio/send.ts).

### Known limit: rotated Microsoft refresh token on a crash

- **Problem:** Graph rotates the refresh token on every refresh, and a crash between the token response and `connection.link_email` loses the new one.
- **Choice:** let that mailbox end `disabled` and ask the broker to reconnect; never fall back to a stale refresh token.
- **Keep aligned:** [token refresh](../../apps/worker/src/mailbox.ts), [link command](../../packages/core/src/commands/connection-link-email.ts), [link contract](../../packages/contracts/src/commands/connection.ts).
