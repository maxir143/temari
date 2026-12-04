# Twilio

One Temari account maps to one Twilio subaccount. `connection.connect_twilio` stores the
subaccount credentials encrypted; the worker decrypts them for each send.

`sig` verifies `X-Twilio-Signature`: base64 HMAC-SHA1 of the public request URL plus every
form parameter name and value in name order. `webhook` parses inbound messages and status
callbacks; inbound answers with an empty TwiML `<Response/>`.

`sendTwilioMessage` posts basic-auth form data to the Messages API. Network failures, 429 and
5xx raise `TwilioRetryableError`; a 4xx raises an error containing only `twilio <status> <code>`
so provider text (which can echo tokens and numbers) never reaches our logs or messages.

`templates.ts` reads `TWILIO_TEMPLATES` as JSON; keys are template keys and values hold the
`contentSid` per `es-MX`/`es-ES`. A missing template or locale is a non-retryable error.

shortcut: media download comes with the media pipeline; inbound bodies carry a `[media]` marker.
Template variables come from `messages.meta.template_vars` and are sent as `ContentVariables` (JSON).
