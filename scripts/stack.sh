#!/usr/bin/env bash
# One local stack: dev watchers + dev Postgres, one on and one off switch.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STATE="$ROOT/.dev"
ENV_FILE="$ROOT/.env"
DEV_OVERRIDES="$ROOT/.env.dev"
DEV_LOG="$STATE/dev.log"
PIDFILE="$STATE/dev.pid"
E2E_PROJECT="temari-e2e"
SLOTS="$(cd "$ROOT" && git rev-parse --path-format=absolute --git-common-dir)/temari-slots"
MAX_SLOTS=5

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

# Slot registry lives in the git common dir, shared by all worktrees.
find_slot() {
  local n
  for n in $(seq 1 "$MAX_SLOTS"); do
    if [[ -f "$SLOTS/$n/path" && "$(cat "$SLOTS/$n/path")" == "$ROOT" ]]; then
      printf '%s\n' "$n"
      return 0
    fi
  done
}

# Lookup, stale cleanup and registration are one atomic step under this lock, so two
# concurrent pnpm dev calls cannot double-register, tear down another's fresh slot, or race a mid-write record.
lock_registry() {
  mkdir -p "$SLOTS"
  exec 9>"$SLOTS/.lock"
  flock -x 9
}

claim_slot() {
  local existing n owner
  # Called via command substitution by start_dev/db_reset, where errexit is
  # disabled: an unchecked lock failure would let allocation run unlocked.
  if ! lock_registry; then
    echo "stack: cannot lock slot registry; refusing to allocate" >&2
    exit 1
  fi
  existing="$(find_slot)"
  if [[ -n "$existing" ]]; then
    printf '%s\n' "$existing"
    return 0
  fi
  for n in $(seq 1 "$MAX_SLOTS"); do
    if [[ -d "$SLOTS/$n" ]]; then
      owner="$(cat "$SLOTS/$n/path" 2>/dev/null || true)"
      if [[ -z "$owner" ]]; then
        # Holder died between creating the dir and writing path; under the lock nobody can be mid-publish, so reclaim.
        rm -rf "$SLOTS/$n"
      elif [[ ! -d "$owner" ]]; then
        if ! docker compose -p "temari-dev-$n" down -v >/dev/null 2>&1; then
          echo "stack: slot $n is stale but its teardown failed (docker down?); keeping its registration so the next dev retries" >&2
          exit 1
        fi
        rm -rf "$SLOTS/$n"
      else
        continue
      fi
    fi
    if mkdir "$SLOTS/$n" 2>/dev/null; then
      printf '%s\n' "$ROOT" > "$SLOTS/$n/path"
      printf '%s\n' "$n"
      return 0
    fi
  done
  {
    echo "stack: all $MAX_SLOTS dev slots are taken:"
    for n in $(seq 1 "$MAX_SLOTS"); do
      echo "  $n  $(cat "$SLOTS/$n/path" 2>/dev/null || true)"
    done
    echo "stop one with pnpm stack release in that worktree"
  } >&2
  exit 1
}

# Call after load_env so slot values override .env.
slot_env() {
  local n="$1"
  DEV_PROJECT="temari-dev-$n"
  PORT="31${n}0"
  PANEL_PORT="31${n}1"
  LANDING_PORT="31${n}2"
  POSTGRES_PORT="31${n}3"
  PUBLIC_URL="http://localhost:$PORT"
  PUBLIC_API_URL="$PUBLIC_URL"
  VITE_API_URL="$PUBLIC_URL"
  CORS_ORIGINS="http://localhost:$PANEL_PORT"
  PUBLIC_PANEL_URL="http://localhost:$PANEL_PORT"
  TMR_SESSION_COOKIE="tmr_session_${PORT}"
  VITE_LANDING_URL="http://localhost:$LANDING_PORT"
  export DEV_PROJECT PORT PANEL_PORT LANDING_PORT POSTGRES_PORT PUBLIC_URL PUBLIC_API_URL \
    VITE_API_URL CORS_ORIGINS PUBLIC_PANEL_URL VITE_LANDING_URL TMR_SESSION_COOKIE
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
  DATABASE_URL="postgres://${POSTGRES_USER}:${POSTGRES_PASSWORD}@localhost:${POSTGRES_PORT}/${POSTGRES_DB}" \
    pnpm --filter @temari/core db:migrate
}

start_dev() {
  local slot
  load_env
  slot="$(claim_slot)"
  slot_env "$slot"
  # Idempotent: a second `pnpm dev` must not race the first for the ports.
  if dev_up; then
    stop_watchers
  fi
  stop_astro
  up_postgres_and_migrate

  export DATABASE_URL="postgres://temari_app:${APP_DB_PASSWORD}@localhost:${POSTGRES_PORT}/${POSTGRES_DB}"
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

  echo "dev: slot $slot | api :$PORT | panel :$PANEL_PORT | landing :$LANDING_PORT | postgres :$POSTGRES_PORT"
  echo "dev: OTP codes print in the worker output; stop with pnpm down"
  wait "$pid"
}

# Stop the watchers, the dev Postgres (volume kept) and the throwaway e2e stack.
down() {
  local slot
  slot="$(find_slot)"
  if [[ -n "$slot" ]]; then
    load_env
    slot_env "$slot"
    stop_watchers
    docker compose -p "$DEV_PROJECT" down
  fi
  docker compose -p "$E2E_PROJECT" down -v
}

status() {
  local slot
  slot="$(find_slot)"
  if [[ -n "$slot" ]]; then
    load_env
    slot_env "$slot"
    echo "slot:     $slot | api :$PORT | panel :$PANEL_PORT | landing :$LANDING_PORT | postgres :$POSTGRES_PORT"
  else
    echo 'slot:     none'
  fi
  if dev_up; then
    printf 'dev:      up\n'
    if [[ -n "$slot" ]] && curl -fsS --max-time 3 "${PUBLIC_URL}/health" >/dev/null 2>&1 \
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
  local slot
  slot="$(find_slot)"
  if [[ -z "$slot" ]]; then
    echo "stack: no dev slot for this worktree; run pnpm dev first" >&2
    exit 1
  fi
  load_env
  slot_env "$slot"
  export DATABASE_URL="postgres://temari_app:${APP_DB_PASSWORD}@localhost:${POSTGRES_PORT}/${POSTGRES_DB}"
  pnpm --filter @temari/core seed "$@"
}

db_reset() {
  local was_up=0 slot
  dev_up && was_up=1
  load_env
  slot="$(claim_slot)"
  slot_env "$slot"
  if (( was_up )); then stop_watchers; fi
  docker compose -p "$DEV_PROJECT" down -v
  up_postgres_and_migrate
  if (( $# > 0 )); then seed "$@"; fi
  if (( was_up )); then exec "$0" dev; fi
}

release() {
  local slot
  lock_registry
  slot="$(find_slot)"
  if [[ -z "$slot" ]]; then
    echo "stack: no slot to release"
    return 0
  fi
  load_env
  slot_env "$slot"
  stop_watchers
  docker compose -p "$DEV_PROJECT" down -v
  rm -rf "$SLOTS/$slot"
  echo "stack: released slot $slot"
}

case "${1:-status}" in
  dev) start_dev ;;
  down) down ;;
  status) status ;;
  db:reset) shift; db_reset "$@" ;;
  seed) shift; seed "$@" ;;
  release) release ;;
  *)
    printf 'usage: %s [dev|down|db:reset [scenario]|seed [scenario]|status|release]\n' "$0" >&2
    exit 2
    ;;
esac
