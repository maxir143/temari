# Resend

`createResendMailer` sends neutral `{to, subject, text}` mail through Resend's
`POST /emails` API. The worker uses it for OTP delivery when `EMAIL_PROVIDER=resend`;
local development prints the mail to the console instead.

`from` must be a sender verified in Resend. `onboarding@resend.dev` only works while
the account is in trial mode and only to the account owner's verified address.

An optional `idempotencyKey` becomes the `Idempotency-Key` header. OTP subscribers pass
the outbox event id, so an at-least-once retry cannot deliver a second code.

Errors carry only the HTTP status and Resend's error name: provider messages can echo
addresses or codes, and codes must never reach logs. Transport and 5xx failures are
retried by the outbox.
