# Gmail channel adapter

OAuth uses one signed, single-use state per connect (`consumeOAuthNonce` checks it in the
API callback), the `gmail.readonly` and `gmail.send` scopes, `access_type=offline` and
`prompt=consent`. Tokens are encrypted by the API before `connection.link_email` stores
them. `invalid_grant` disables the connection: the broker must reconnect.

`api.ts` wraps token exchange, refresh, profile, history, message get and send. It never
puts provider response text, tokens or codes in errors: only a sanitized status/code.
5xx, 429 and network failures throw `GmailRetryableError`; a 404 on history means the
cursor is too old (`GmailHistoryExpiredError`).

History polling uses `startHistoryId`, `historyTypes=messageAdded`, `labelId=INBOX` and
follows `nextPageToken`; the last `historyId` becomes the next cursor. Messages are
retrieved with `format=full`. `mime.ts` builds base64url RFC 2822 messages (RFC 2047
subject, `text/plain; charset=utf-8`, reply headers) and reads the `text/plain` part,
falling back to tag-stripped `text/html`.

shortcut: history paging is capped at 100 pages to stop a stuck provider from spinning;
backfill with `messages.list q=newer_than:Nd` if users report gaps after a cursor reset.
