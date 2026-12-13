#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

P="temari-e2e"

cleanup() {
  if [[ -z "${E2E_BASE_URL:-}" && "${E2E_KEEP:-}" != 1 ]]; then
    docker compose -p "$P" down -v || true
  fi
}
trap cleanup EXIT

wait_http() {
  local url="$1" deadline=$((SECONDS + 60))
  while (( SECONDS < deadline )); do
    if curl -sf "$url" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  echo "e2e: $url did not become ready" >&2
  return 1
}

# With an external stack the caller owns the services (and the browser path).
if [[ -n "${E2E_BASE_URL:-}" ]]; then
  export E2E_API_URL="${E2E_API_URL:-http://localhost:3100}"
  export PUBLIC_URL="$E2E_API_URL"
  status=0
  bun test --timeout 60000 apps/panel/e2e || status=$?
  exit "$status"
fi

if [[ ! -f .env ]]; then cp -n .env.example .env; fi
# shellcheck disable=SC1091
source ./.env
: "${POSTGRES_USER:?POSTGRES_USER is required in .env}"
: "${POSTGRES_DB:?POSTGRES_DB is required in .env}"
# W1 needs a non-empty gate. The panel login flows use fixed accounts so they
# stay allowed; e2e-allowed is the allowlisted control in the waitlist walk.
# The six walk accounts are fixed: the stack boots on an empty volume each run,
# so `walks.e2e.test.ts` needs no run-stamped address in this mode.
export SIGNUP_ALLOWLIST=e2e-login@ejemplo.test,e2e-inbox@ejemplo.test,e2e-inbox-channel@ejemplo.test,e2e-settings@ejemplo.test,e2e-allowed@ejemplo.test,e2e-simulator@ejemplo.test,e2e-walk1@ejemplo.test,e2e-walk2@ejemplo.test,e2e-walk3@ejemplo.test,e2e-walk4@ejemplo.test,e2e-walk5@ejemplo.test,e2e-walk6@ejemplo.test,e2e-walk7@ejemplo.test,e2e-walk8@ejemplo.test
# The dev-only private-URL permission must not leak in from a local .env.
export WEBHOOK_ALLOW_PRIVATE=
# The e2e stack has no vendor clients: the fake senders are the transport under test.
export MESSAGE_SENDERS_FAKE=1
# Dev mail is printed by the worker; tests read the code from its log.
# The API origin used by the tests; callers with a tunnel or shifted ports can override.
export E2E_API_URL="${E2E_API_URL:-http://localhost:3100}"
# Twilio signatures must use the same origin the API verifies against.
export PUBLIC_URL="$E2E_API_URL"

docker compose -p "$P" up --build -d --wait \
  postgres migrate api worker panel landing

wait_http http://localhost:8080
wait_http http://localhost:8081
wait_http http://localhost:3100/health

status=0
bun test --timeout 60000 apps/panel/e2e || status=$?
echo "e2e finished with status $status"
exit "$status"
