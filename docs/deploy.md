# Deploy

Temari ships no TLS. A self-hoster puts their own reverse proxy (Caddy, Traefik, nginx) in front and follows this checklist.

## Containers

The diagram shows which containers talk to which in a self-hosted install. Each app ships as one image; compose builds them from the same Dockerfile.

```mermaid
flowchart TD
  host["Host system"]
  proxy["Reverse proxy (TLS)"]
  migrate["migrate (runs once)"]
  postgres[("Postgres")]
  api["API"]
  worker["Worker"]
  panel["Panel (private)"]
  landing["Landing (static)"]
  migrate -->|"schema"| postgres
  api -->|"reads and writes"| postgres
  worker -->|"drains the outbox"| postgres
  host -->|"HTTPS commands"| proxy
  proxy --> api
  panel -->|"operator key added by proxy"| api
  worker -->|"signed webhooks"| host
```

The landing has no link to the API or the worker. It is a static page.

## Environment variables

Compose and the apps read these. Set the ones you need. Secrets are listed in the section below.

| Variable | Read by | Default | Use |
| --- | --- | --- | --- |
| `PORT` | API | `3100` | API listen port |
| `WORKER_HEALTH_PORT` | worker | unset (no health server); compose sets `3101` | health endpoint port |
| `POLL_MS` | worker | `1000` | fallback poll for scheduled retries and lost notifications |
| `POSTGRES_PORT` | compose | `5433` | Postgres port, published on loopback only |
| `PANEL_API_UPSTREAM` | panel container | set by compose to the API | where the panel's nginx sends `/v1` |
| `VITE_LANDING_URL` | landing build | `http://localhost:8081` | the landing's own public URL, baked in at build time |
| `VITE_API_URL` | panel dev proxy | `http://localhost:3100` | API target of the dev proxy |

## Proxy and ports

- Proxy terminates TLS and routes the API domain to `127.0.0.1:3100` — Temari terminates no TLS itself and compose publishes only loopback.
- Compose binds every published port to `127.0.0.1` — keep it so, so the proxy is the only public entry point.
- The panel is an optional private dev helper: never expose it, never route a domain to `127.0.0.1:8080`, and never rely on it for auth. It has no authentication and its proxy injects `OPERATOR_KEY` server-side. Auth, sign-up and people management are the host's layer.
- The panel container's nginx proxies `/v1` to `PANEL_API_UPSTREAM` with `OPERATOR_KEY` in `Authorization`; keep it on localhost/private network, never internet-facing.

## Health checks

- API `GET /health` and worker `GET /health` on `WORKER_HEALTH_PORT` return 200 when the DB answers and 503 when it does not; the worker also returns 503 while shutting down — a proxy or supervisor gets a usable status without internal error details.
- Both health responses send `Cache-Control: no-store` — no proxy serves a stale status after a failure or recovery.

## Telemetry

- API and worker always write one JSON log line per event to stdout (`error` to stderr) — an operator gets structured logs without a collector.
- OTLP export of logs, metrics and traces happens only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set, and standard OpenTelemetry env vars such as `OTEL_EXPORTER_OTLP_HEADERS` apply — an unset endpoint exports nothing.
- Metric names: `temari.http.requests`, `temari.http.duration`, `temari.outbox.processed`, `temari.lane.opened`, `temari.lane.closed` — alerts and dashboards bind to these names.
- Langfuse tracing stays keyed on its own `LANGFUSE_*` env vars, independent of OTLP — either can be enabled without the other.
- `LANGFUSE_TRACING_ENVIRONMENT` tags Langfuse traces: `dev` (default in compose) or `prod`; set `prod` on a production host so dev and prod traces can be filtered apart.

## Headless bootstrap

1. Generate the operator key (`openssl rand -hex 32`) and set `OPERATOR_KEY` in the API environment. An unset value disables the operator surface.
2. Create an account and capture its owner key (all scopes, shown once):

```sh
curl -sS -X POST https://api.example.com/v1/commands/account.create \
  -H "Authorization: Bearer $OPERATOR_KEY" \
  -H "Content-Type: application/json" \
  -d '{"email":"operaciones@inmobiliaria.mx","name":"Inmobiliaria Sierra","country":"MX","timezone":"America/Mexico_City"}'
```

The response carries `account_id`, `api_key_id` and `api_key`. Store `api_key` in the host's secret store; the API never shows it again.

3. Act on an account as the operator by sending `X-Account` (email or account id):

```sh
curl -sS -X POST https://api.example.com/v1/queries/account.me \
  -H "Authorization: Bearer $OPERATOR_KEY" \
  -H "X-Account: operaciones@inmobiliaria.mx" \
  -H "Content-Type: application/json" \
  -d '{}'
```

4. Issue narrower integration keys over HTTP with the owner key (or the operator plus `X-Account`):

```sh
curl -sS -X POST https://api.example.com/v1/commands/apikey.issue \
  -H "Authorization: Bearer $OWNER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"crm-integration","scopes":["leads:read","leads:write"]}'
```

Rotate by issuing the new key, deploying it, then revoking the old one:

```sh
curl -sS -X POST https://api.example.com/v1/commands/apikey.revoke \
  -H "Authorization: Bearer $OWNER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"api_key_id":"<old key id>"}'
```

5. Connect an MCP client with a `tmr_` key in its client config; the operator key is rejected on `/v1/mcp`:

```sh
claude mcp add temari --transport http https://api.example.com/v1/mcp \
  --header "Authorization: Bearer tmr_..."
```

MCP never exposes key lifecycle commands, so key secrets never enter the model session.

## Secrets and production safety

- `OPERATOR_KEY`, `SECRETS_KEY`, `POSTGRES_PASSWORD` and `APP_DB_PASSWORD` are fresh per instance — the operator key is the root credential, and the API and worker encrypt account secrets (model keys, provider tokens, webhook secrets, MCP bearer keys) with `SECRETS_KEY`.
- `NODE_ENV=production` is the image default — keep it, so production guards stay on.
- `WEBHOOK_ALLOW_PRIVATE` must stay empty — the API and worker refuse to start in production when it is `1`, and setting it would allow private and http webhook targets.
- Never drop `SECRETS_KEY_PREVIOUS` before the re-encrypt succeeds — secrets still under the old key become unreadable.
- Temari keeps lead data until the operator erases it: call `lead.purge { lead_id }` per lead (`api_key` or `operator`; it cannot be undone). Done and failed event rows are kept until then. Retention, backups, logs and trace stores are the operator's duty.

### Rotate `SECRETS_KEY`

1. Generate a new key (`openssl rand -base64 32`).
2. Set `SECRETS_KEY_PREVIOUS` to the current key and `SECRETS_KEY` to the new key, for the API and the worker.
3. Restart the API and the worker. New writes use the new key; reads accept both.
4. Run `pnpm --filter @temari/core secrets:reencrypt` with `DATABASE_URL` set to the same database URL `db:migrate` uses. Locally: `pnpm secrets:reencrypt`. It rewrites every stored ciphertext in one transaction and prints one count per table; a value neither key opens aborts the run with its table and id and changes nothing. Safe to rerun. A write that lands concurrently with the run is re-read and re-encrypted instead of being overwritten, and a row that keeps changing aborts the run (safe to rerun).
5. Remove `SECRETS_KEY_PREVIOUS` and restart.

## Lead media links

- The worker fetches a lead's voice note or photo from the link the host sent, only when the account binds the `transcripts` or `images` slot and only while the link has no text — the deployer owns network safety, so Temari does not check addresses here.
- With `MEDIA_ALLOWED_DOMAINS` empty, anyone with an account's API key can make the worker request any address it can reach, private ones included. On an instance shared by several clients, set the list (`files.example.com` matches `example.com`; a look-alike host does not) or limit the worker's outbound network at the host or firewall.
- Private http links work by default. Set `MEDIA_HTTPS_ONLY=1` to require https.
- Redirects are followed up to 3 times, each hop checked against the list.

## Static builds

- Landing image build arg `VITE_LANDING_URL` is baked into the static build at build time, and its default is localhost. The landing is a public static page with no forms, no login, no link to the panel, no API calls and no public commands.
