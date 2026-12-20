# Deploy

Temari ships no TLS. A self-hoster puts their own reverse proxy (Caddy, Traefik, nginx) in front and follows this checklist.

## Proxy and ports

- Proxy terminates TLS and routes the API domain to `127.0.0.1:3100` and the panel domain to `127.0.0.1:8080` (compose maps panel nginx `:80`) — Temari terminates no TLS itself and compose publishes only loopback.
- Compose binds every published port to `127.0.0.1` — keep it so, so the proxy is the only public entry point.
- `PUBLIC_URL=https://…` — the session cookie gets `Secure` only when `PUBLIC_URL` starts with `https://`; the API warns in production otherwise.

## Origins and proxy trust

- `CORS_ORIGINS` is the https panel origin — the API sets credentialed CORS only for allowlisted origins.
- Panel and API stay same-site (for example `panel.example.com` and `api.example.com`) — the session cookie is `SameSite=Strict`, so a cross-site panel cannot ride it.
- `TRUST_PROXY=1` only when a proxy sits in front and overwrites or appends `X-Forwarded-For` — the API then keys public rate limits by the last `X-Forwarded-For` entry; with it unset the socket address is used, while trusting a header clients can reach lets them spoof their IP.

## Secrets and production safety

- `SECRETS_KEY`, `POSTGRES_PASSWORD` and `APP_DB_PASSWORD` are fresh per instance — the API and worker encrypt account secrets (model keys, provider tokens, webhook secrets, MCP bearer keys, connection credentials) and quarantined inbound bodies with `SECRETS_KEY`, and shared database credentials weaken tenant isolation.
- `NODE_ENV=production` is the image default — keep it, so production guards stay on.
- `WEBHOOK_ALLOW_PRIVATE` must stay empty — the API and worker refuse to start in production when it is `1`, and setting it would allow private and http webhook targets.

## OTP and public URLs

- OTP delivery stays on the `log` channel until an account sets `webhook` — `log` prints codes in the worker log; `webhook` sends the signed `temari.auth.otp_requested.v1` event through active subscriptions and falls back to log.
- Panel and landing image build args `VITE_API_URL`, `VITE_LANDING_URL`, `PUBLIC_API_URL` and `PUBLIC_PANEL_URL` must be the public https URLs — the Dockerfile ARGs are baked into the static build at build time, and their defaults are localhost.
