#!/usr/bin/env bash
# One active environment: dev (hot reload) or main (built staging stack).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BASE="${TEMARI_STAGING:-$HOME/temari-staging}"
STATE="$BASE/state"
ENV_FILE="$ROOT/.env"
DEV_OVERRIDES="$ROOT/.env.dev"
DEV_LOG="$STATE/dev.log"
PIDFILE="$STATE/dev.pid"
MODEFILE="$STATE/active-mode"
DEV_PROJECT="temari-dev"
STAGING_PROJECT="temari-staging"
STATUS_TARGET="${STATUS_FILE:-/home/agent/staging/status.json}"

cd "$ROOT"
mkdir -p "$STATE"
touch "$DEV_LOG"
chmod 600 "$DEV_LOG"

mode() { cat "$MODEFILE" 2>/dev/null || echo none; }
set_mode() { printf '%s\n' "$1" > "$MODEFILE"; }

load_env() {
  if [[ ! -f "$ENV_FILE" ]]; then
    echo "stack: missing $ENV_FILE; cp .env.example .env" >&2
    exit 1
  fi
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  # Only the dev watchers read these overrides. Deploy reads .env alone, so a
  # fake provider or relaxed local webhook guard can never leak into staging.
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

stop_staging_public() {
  # Keep the staging database running; stop the worker and HTTP services.
  docker compose -p "$STAGING_PROJECT" stop api worker panel landing >/dev/null 2>&1 || true
}

# Astro dev daemonizes itself, so pnpm cannot stop it with the watcher group.
stop_astro() {
  pnpm --filter @temari/landing exec astro dev stop >/dev/null 2>&1 || true
}

stop_dev() {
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
  set_mode none
}

dev_health_ok() {
  load_env
  curl -fsS --max-time 3 "${PUBLIC_URL}/health" >/dev/null 2>&1 || return 1
  curl -fsS --max-time 3 "${VITE_LANDING_URL}/" >/dev/null 2>&1 || return 1
  return 0
}

start_dev() {
  load_env
  # Idempotent: a second `pnpm dev` must not race the first for the ports.
  if [[ -f "$PIDFILE" ]] && kill -0 "$(cat "$PIDFILE" 2>/dev/null)" 2>/dev/null; then
    stop_dev
  fi
  stop_astro
  # Claim the ports before stopping staging so a cron tick cannot race us.
  set_mode dev
  trap 'stop_dev' EXIT INT TERM
  stop_staging_public

  stop_astro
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
  local migrate_url="postgres://${POSTGRES_USER}:${POSTGRES_PASSWORD}@localhost:5432/${POSTGRES_DB}"
  DATABASE_URL="$migrate_url" pnpm --filter @temari/core db:migrate

  export DATABASE_URL="postgres://temari_app:${APP_DB_PASSWORD}@localhost:5432/${POSTGRES_DB}"
  export SIGNUP_ALLOWLIST=
  # Astro auto-backgrounds dev when it detects an agent; keep it in the watcher group.
  export ASTRO_DEV_BACKGROUND=0

  # shellcheck disable=SC2086
  # Keep a log so e2e tests can read console OTP codes without a tty.
  pnpm -r --parallel \
    --filter @temari/api --filter @temari/worker \
    --filter @temari/panel --filter @temari/landing dev \
    > >(tee -a "$DEV_LOG") 2>&1 &
  local pid=$!
  printf '%s\n' "$pid" > "$PIDFILE"
  set_mode dev

  echo "dev: api :3100 | panel :8080 | landing :8081 | postgres :5432"
  echo "dev: OTP codes print in the worker output; stop with pnpm dev:stop"
  wait "$pid"
}

status() {
  local current deployed active
  current="$(git -C "$ROOT" rev-parse main 2>/dev/null || echo unknown)"
  deployed="$(cat "$STATE/last-sha" 2>/dev/null || echo none)"
  active="$(mode)"
  printf 'mode:     %s\n' "$active"
  printf 'main:     %s\n' "$current"
  printf 'deployed: %s\n' "$deployed"
  if [[ -f "$STATUS_TARGET" ]]; then
    printf 'heartbeat: '; cat "$STATUS_TARGET"
  fi
  case "$active" in
    dev)
      if dev_health_ok; then echo 'health:   dev ok'; else echo 'health:   dev DOWN'; fi
      ;;
    main)
      if curl -fsS --max-time 3 "${PUBLIC_URL:-http://localhost:3100}/health" >/dev/null 2>&1; then
        echo 'health:   main ok'
      else
        echo 'health:   main DOWN'
      fi
      ;;
    *) echo 'health:   no active mode' ;;
  esac
}

case "${1:-status}" in
  dev) start_dev ;;
  dev:stop) stop_dev ;;
  status) status ;;
    db:reset)  # Wipe the dev Postgres volume and re-migrate from scratch.
    was_dev=0
    [[ "$(mode)" == dev ]] && was_dev=1
    load_env
    (( was_dev )) && stop_dev
    docker compose -p "$DEV_PROJECT" down -v
    docker compose -p "$DEV_PROJECT" up -d postgres
    i=0 ready=1
    for i in $(seq 1 30); do
      if docker compose -p "$DEV_PROJECT" exec -T postgres \
          pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB" >/dev/null 2>&1; then
        ready=0; break
      fi
      sleep 1
    done
    if (( ready != 0 )); then
      echo "stack: dev postgres did not become ready" >&2
      exit 1
    fi
    DATABASE_URL="postgres://${POSTGRES_USER}:${POSTGRES_PASSWORD}@localhost:5432/${POSTGRES_DB}" \
      pnpm --filter @temari/core db:migrate
    if (( was_dev )); then exec "$0" dev; fi
    ;;
  restart)  # Restart whichever mode is active; dev stays in the foreground.
    case "$(mode)" in
      dev) stop_dev; exec "$0" dev ;;
      main) exec "$(dirname "$0")/deploy.sh" force ;;
      *)
        printf 'stack: nothing to restart; start with pnpm dev or pnpm main\n' >&2
        exit 1
        ;;
    esac
    ;;
  *)
    printf 'usage: %s [dev|dev:stop|main|restart|db:reset|status]\n' "$0" >&2
    exit 2
    ;;
esac
