#!/usr/bin/env bash
# Persistent, private proof environment on the existing dev ports.
# Fakes run on fixed host ports 8026/8028 so the operator's tunnels stay stable.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

PROJECT="${TEMARI_DEV_PROJECT:-temari-dev}"
STATE="${TEMARI_STAGING:-$HOME/temari-staging}/state"
MODEFILE="$STATE/active-mode"
OVERRIDES="$ROOT/.env.dev"
API="${PUBLIC_URL:-http://localhost:3000}"

if [[ -f .env ]]; then
  # shellcheck disable=SC1091
  . ./.env
  API="${PUBLIC_URL:-$API}"
fi
# The proof key is a test account's BYOK key, never a hosted default.
if [[ -f "$ROOT/.env.dev" ]]; then
  # shellcheck disable=SC1090
  . "$ROOT/.env.dev"
fi

health() { curl -fsS --max-time 3 "$API/health" >/dev/null 2>&1; }
fake_ready() { curl -fsS --max-time 3 "$1/requests" >/dev/null 2>&1; }

write_overrides() {
  if [[ -f "$OVERRIDES" ]]; then
    echo "proof: keeping existing $OVERRIDES"
    return
  fi
  cat > "$OVERRIDES" <<'EOF'
# Dev-only proof overrides. Gitignored. Never copy these into .env or staging.
TWILIO_API_BASE=http://localhost:8026
WEBHOOK_ALLOW_PRIVATE=1
TWILIO_TEMPLATES='{"welcome":{"es-MX":{"contentSid":"HXproofwelcome00000000000000000000001"},"es-ES":{"contentSid":"HXproofwelcome00000000000000000000002"}}}'
EOF
  chmod 600 "$OVERRIDES"
  echo "proof: wrote $OVERRIDES"
}

up() {
  write_overrides
  local active_mode
  active_mode="$(cat "$MODEFILE" 2>/dev/null || echo none)"
  if [[ "$active_mode" != dev && "$active_mode" != none ]]; then
    echo "proof: mode is $active_mode; switch away from that stack first" >&2
    exit 1
  fi
  if [[ "$(cat "$MODEFILE" 2>/dev/null || echo none)" == dev ]] || [[ -f "$STATE/dev.pid" ]]; then
    # Config is read at boot; restart the watchers to pick up .env.dev.
    bash scripts/stack.sh dev:stop >/dev/null 2>&1 || true
    printf 'dev\n' > "$MODEFILE"
  fi
  if ! health; then
    mkdir -p "$STATE"
    nohup bash scripts/dev.sh > "$STATE/proof-launch.log" 2>&1 &
    local i
    for i in $(seq 1 60); do
      health && break
      sleep 1
    done
  fi
  health || { echo "proof: dev API did not become healthy" >&2; exit 1; }

  docker compose -p "$PROJECT" --profile smoke up -d fake-twilio fake-webhook
  local i
  for i in $(seq 1 30); do
    if fake_ready http://localhost:8026 && fake_ready http://localhost:8028; then break; fi
    sleep 1
  done
  fake_ready http://localhost:8026 && fake_ready http://localhost:8028 \
    || { echo "proof: fake services did not become healthy" >&2; exit 1; }
  echo "proof: up — api :3000 | panel :8080 | landing :8081 | twilio fake :8026 | webhook fake :8028"
}

down() {
  docker compose -p "$PROJECT" --profile smoke stop fake-twilio fake-webhook >/dev/null || true
  echo "proof: fakes stopped; dev stack untouched (remove .env.dev and restart dev to restore real provider settings)"
}

status() {
  printf 'api:      '; curl -sf --max-time 3 "$API/health" || echo DOWN; echo
  printf 'panel:    '; curl -sf -o /dev/null -w '%{http_code}\n' --max-time 3 "${VITE_PANEL_URL:-http://localhost:8080}/" || echo DOWN
  printf 'twilio:   '; fake_ready http://localhost:8026 && echo ok || echo DOWN
  printf 'webhook:  '; fake_ready http://localhost:8028 && echo ok || echo DOWN
  docker compose -p "$PROJECT" --profile smoke ps fake-twilio fake-webhook
}

run() {
  health || { echo "proof: run 'bash scripts/proof.sh up' first" >&2; exit 1; }
  PROOF_API="$API" \
  PROOF_DEV_LOG="$STATE/dev.log" \
  PROOF_COMPOSE_PROJECT="$PROJECT" \
  PROOF_PUBLIC_URL="${PUBLIC_URL:-http://localhost:3000}" \
  PROOF_POSTGRES_USER="${POSTGRES_USER:-temari}" \
  PROOF_POSTGRES_DB="${POSTGRES_DB:-temari}" \
  PROOF_BYOK_API_KEY="${PROOF_BYOK_API_KEY:-}" \
  PROOF_MODEL="${PROOF_MODEL:-}" \
    node scripts/proof/scenario.mjs "$@"
}

case "${1:-status}" in
  up) up ;;
  down) down ;;
  status) status ;;
  run) shift; run "$@" ;;
  *)
    echo "usage: $0 [up|down|status|run [--csv path] [--limit n]]" >&2
    exit 2
    ;;
esac
