#!/usr/bin/env bash
# One local stack: dev watchers + dev Postgres, one on and one off switch.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STATE="$ROOT/.dev"
ENV_FILE="$ROOT/.env"
DEV_OVERRIDES="$ROOT/.env.dev"
DEV_LOG="$STATE/dev.log"
PIDFILE="$STATE/dev.pid"
DEV_PROJECT="temari-dev"
E2E_PROJECT="temari-e2e"

cd "$ROOT"
mkdir -p "$STATE"
touch "$DEV_LOG"
chmod 600 "$DEV_LOG"

load_env() {
  if [[ ! -f "$ENV_FILE" ]]; then
    echo "stack: missing $ENV_FILE; cp .env.example .env" >&2
    exit 1
  fi
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  # Only the dev watchers read these overrides. scripts/e2e.sh reads .env alone,
  # so a fake provider or relaxed local webhook guard cannot leak into e2e.
  if [[ -f "$DEV_OVERRIDES" ]]; then
    # shellcheck disable=SC1090
    . "$DEV_OVERRIDES"
  fi
  set +a
  : "${POSTGRES_USER:?POSTGRES_USER is required in .env}"
  : "${POSTGRES_PASSWORD:?POSTGRES_PASSWORD is required in .env}"
  : "${POSTGRES_DB:?POSTGRES_DB is required in .env}"
  : "${APP_DB_PASSWORD:?APP_DB_PASSWORD is required in .env}"
}

# Astro dev daemonizes itself, so pnpm cannot stop it with the watcher group.
stop_astro() {
  pnpm --filter @temari/landing exec astro dev stop >/dev/null 2>&1 || true
}

stop_watchers() {
  stop_astro
  if [[ -f "$PIDFILE" ]]; then
    local pid
    pid="$(cat "$PIDFILE")"
    if [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
      local i
      for i in 1 2 3 4 5; do
        kill -0 "$pid" 2>/dev/null || break
        sleep 0.2
      done
      kill -9 "$pid" 2>/dev/null || true
    fi
    rm -f "$PIDFILE"
  fi
}

dev_up() {
  [[ -f "$PIDFILE" ]] && kill -0 "$(cat "$PIDFILE" 2>/dev/null)" 2>/dev/null
}

# Postgres up + wait + migrate. Shared by dev and db:reset.
up_postgres_and_migrate() {
  docker compose -p "$DEV_PROJECT" up -d postgres
  local i ready=1
  for i in $(seq 1 30); do
    if docker compose -p "$DEV_PROJECT" exec -T postgres \
        pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB" >/dev/null 2>&1; then
      ready=0
      break
    fi
    sleep 1
  done
  if (( ready != 0 )); then
    echo "stack: dev postgres did not become ready" >&2
    exit 1
  fi
  DATABASE_URL="postgres://${POSTGRES_USER}:${POSTGRES_PASSWORD}@localhost:5432/${POSTGRES_DB}" \
    pnpm --filter @temari/core db:migrate
}

start_dev() {
  load_env
  # Idempotent: a second `pnpm dev` must not race the first for the ports.
  if dev_up; then
    stop_watchers
  fi
  stop_astro
  up_postgres_and_migrate

  export DATABASE_URL="postgres://temari_app:${APP_DB_PASSWORD}@localhost:5432/${POSTGRES_DB}"
  export SIGNUP_ALLOWLIST=
  # Astro auto-backgrounds dev when it detects an agent; keep it in the watcher group.
  export ASTRO_DEV_BACKGROUND=0

  # shellcheck disable=SC2086
  # Crashed or interrupted dev run must not leave orphan watchers.
  trap 'stop_watchers' EXIT INT TERM

  # Keep a log so e2e tests can read console OTP codes without a tty.
  pnpm -r --parallel \
    --filter @temari/api --filter @temari/worker \
    --filter @temari/panel --filter @temari/landing dev \
    > >(tee -a "$DEV_LOG") 2>&1 &
  local pid=$!
  printf '%s\n' "$pid" > "$PIDFILE"

  echo "dev: api :3100 | panel :8080 | landing :8081 | postgres :5432"
  echo "dev: OTP codes print in the worker output; stop with pnpm down"
  wait "$pid"
}

# Stop the watchers, the dev Postgres (volume kept) and the throwaway e2e stack.
down() {
  stop_watchers
  docker compose -p "$DEV_PROJECT" down
  docker compose -p "$E2E_PROJECT" down -v
}

status() {
  if dev_up; then
    printf 'dev:      up\n'
    if load_env && curl -fsS --max-time 3 "${PUBLIC_URL}/health" >/dev/null 2>&1 \
        && curl -fsS --max-time 3 "${VITE_LANDING_URL}/" >/dev/null 2>&1; then
      echo 'health:   dev ok'
    else
      echo 'health:   dev DOWN'
    fi
  else
    printf 'dev:      down\n'
  fi
}

seed() {
  load_env
  export DATABASE_URL="postgres://temari_app:${APP_DB_PASSWORD}@localhost:5432/${POSTGRES_DB}"
  pnpm --filter @temari/core seed "$@"
}

db_reset() {
  local was_up=0
  dev_up && was_up=1
  load_env
  if (( was_up )); then stop_watchers; fi
  docker compose -p "$DEV_PROJECT" down -v
  up_postgres_and_migrate
  if (( $# > 0 )); then seed "$@"; fi
  if (( was_up )); then exec "$0" dev; fi
}

case "${1:-status}" in
  dev) start_dev ;;
  down) down ;;
  status) status ;;
  db:reset) shift; db_reset "$@" ;;
  seed) shift; seed "$@" ;;
  *)
    printf 'usage: %s [dev|down|db:reset [scenario]|seed [scenario]|status]\n' "$0" >&2
    exit 2
    ;;
esac
