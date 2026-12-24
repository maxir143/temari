# Example host

A small Node 24 host with one plain chat page and no dependencies. It runs the full local loop:

- `lead.ingest` and `message.receive` for the first message, then `message.receive` for each later lead message.
- `message.typing` while the visitor writes: at most one call every 5 seconds, `stopped` when the box is empty or 5 seconds pass without a key, and no `stopped` before a sent `message.receive`, which clears the signal itself.
- A signed webhook endpoint that verifies Standard Webhooks signatures and the timestamp in constant time, reads the raw body with a size limit and ignores an event id it has already seen.
- On `temari.message.delivery_requested.v1`, the reply is shown on the page and the host reports `message.delivery` as `delivered`.

The page renders all text with `textContent`, never as HTML. State lives in the server's memory and is lost on restart. This example is for local use only: the page has no login. The server binds to `127.0.0.1` and keeps the API key server-side. Run it from the repository root.

## Setup against the local dev stack

1. Set `WEBHOOK_ALLOW_PRIVATE=1` in `.env` at the repository root by hand (add the line if it is missing). The API checks it when the subscription is created and the worker checks it when delivering to the loopback URL. Restart `pnpm dev` if it was already running. Start a slot and seed an account:

   ```sh
   pnpm dev
   ```

   In another terminal, seed `mx-broker` (bind a chat model with `LLM_PROVIDER`, `LLM_APIKEY` and `LLM_MODEL` as the root README explains, or the assistant cannot reply):

   ```sh
   pnpm seed mx-broker
   ```

   `pnpm seed` prints the account's `api_key`; copy it as `OWNER_KEY`. `pnpm dev` prints the API port `31N0`; set `API` to it (slot 1 is `http://localhost:3110`):

   ```sh
   API=http://localhost:3110
   OWNER_KEY=tmr_...
   ```

2. Create a host key with only `leads:write`:

   ```sh
   curl -sS -X POST "$API/v1/commands/apikey.issue" \
     -H "Authorization: Bearer $OWNER_KEY" \
     -H "Content-Type: application/json" \
     -d '{"name":"example-host","scopes":["leads:write"]}'
   ```

   Copy the returned `api_key` as `TEMARI_API_KEY`.

3. Create the webhook subscription with the owner key:

   ```sh
   curl -sS -X POST "$API/v1/commands/webhook.create" \
     -H "Authorization: Bearer $OWNER_KEY" \
     -H "Content-Type: application/json" \
     -d '{"url":"http://127.0.0.1:8787/webhook","event_types":["temari.message.delivery_requested.v1"]}'
   ```

   Copy the returned `secret` (`whsec_...`) as `TEMARI_WEBHOOK_SECRET`.

4. Start the host and open `http://127.0.0.1:8787`:

   ```sh
   TEMARI_API_URL=http://localhost:3110 \
   TEMARI_API_KEY=tmr_... \
   TEMARI_WEBHOOK_SECRET=whsec_... \
   PORT=8787 \
   node examples/host/server.ts
   ```

   Enter a name, phone and a first message. The assistant reply arrives through the webhook, and the page shows both sides of the conversation. Restart the server to clear the in-memory conversation.

## Self-check

The signature check has a `node:test` file:

```sh
node --test examples/host/
```
