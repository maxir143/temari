# Outlook channel adapter

`oauth.ts` reuses the signed, single-use state pattern from Gmail connect (account, api key,
expiry, nonce) with the Microsoft scopes `offline_access Mail.Read Mail.Send User.Read`.
`consumeOAuthNonce` and the API-key re-check happen in the connect callback. Microsoft rotates
the refresh token, so every refresh result — including the new refresh token — is persisted.
`invalid_grant` disables the connection: the broker must reconnect.

`api.ts` wraps token exchange/refresh, `/me` mailbox lookup, delta polling and send. It never
puts provider response text, tokens or codes in errors: only a sanitized status/code. 429/503,
5xx and network failures throw `OutlookRetryableError`; a 410 on delta means the cursor expired
(`OutlookCursorExpiredError`) and a fresh sync starts from now. Paging links are followed only
when their origin is `https://graph.microsoft.com/`.

The first delta call uses `$select=from,subject,body,internetMessageId,conversationId,receivedDateTime`,
`$filter=receivedDateTime ge <connect time ISO>` and `Prefer: outlook.body-content-type="text"`.
NextLinks are followed; the final `@odata.deltaLink` is stored as the next cursor. Removed items
are skipped. New threads go to `/me/sendMail` (202, no provider id); a reply to a known inbound
goes to `/me/messages/{graph id}/reply` (202).

shortcut: delta paging is capped at 100 pages to stop a stuck provider from spinning; backfill
with a fresh filtered sync if users report gaps after a cursor reset.
