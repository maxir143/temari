#!/usr/bin/env bash
# Promote the current main tip into the local staging stack.
# Called by cron through an external launcher that runs the committed main copy.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO="${TEMARI_REPO:-$(cd "$SCRIPT_DIR/.." && pwd)}"
BASE="${TEMARI_STAGING:-$HOME/temari-staging}"
ENV_FILE="$REPO/.env"
OVERLAY="$SCRIPT_DIR/../compose.staging.yaml"
STATE="$BASE/state"
LOG="$STATE/deploy.log"
LAST="$STATE/last-sha"
BACKUPS="$STATE/backups"
RELEASES="$BASE/releases"
MODEFILE="$STATE/active-mode"
PROJECT="temari-staging"
IMAGES=("${PROJECT}-migrate" "${PROJECT}-api" "${PROJECT}-worker" "${PROJECT}-panel" "${PROJECT}-landing")
KEEP_RELEASES=2
KEEP_BACKUPS=2
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-90}"

mkdir -p "$STATE" "$BACKUPS" "$RELEASES"

log() {
  printf '%s %s\n' "$(date -u +%FT%TZ)" "$*" | tee -a "$LOG"
}

env_value() {
  local line
  line="$(grep "^${1}=" "$ENV_FILE" 2>/dev/null | head -1 || true)"
  printf '%s' "${line#*=}" | sed 's/^"//; s/"$//'
}

active_mode() { cat "$MODEFILE" 2>/dev/null || echo main; }

STATUS_TARGET="${STATUS_FILE:-/home/agent/staging/status.json}"

# Atomic heartbeat. Adding "mode" is backward compatible with old readers.
write_status() {
  local result="$1" stage="$2" sha="$3" subject="$4" mode="$5" dir tmp
  dir="$(dirname "$STATUS_TARGET")"
  mkdir -p "$dir"
  tmp="$(mktemp "$dir/.status.XXXXXX")"
  PAYLOAD_PATH="$tmp" STATUS_RESULT="$result" STATUS_STAGE="$stage" \
  STATUS_SHA="$sha" STATUS_SUBJECT="$subject" STATUS_MODE="$mode" python3 - <<'PY'
import json, os, time

with open(os.environ["PAYLOAD_PATH"], "w") as f:
    json.dump({
        "sha": os.environ["STATUS_SHA"],
        "at": int(time.time()),
        "result": os.environ["STATUS_RESULT"],
        "stage": os.environ["STATUS_STAGE"],
        "subject": os.environ["STATUS_SUBJECT"],
        "mode": os.environ["STATUS_MODE"],
    }, f, separators=(",", ":"))
    f.write("\n")
PY
  mv "$tmp" "$STATUS_TARGET"
}

compose() {
  local dir="$1" tag="$2" allowlist
  allowlist="$(env_value STAGING_SIGNUP_ALLOWLIST)"
  shift 2
  # One .env holds dev defaults; main mode owns these two overrides.
  EMAIL_PROVIDER=resend SIGNUP_ALLOWLIST="$allowlist" DEPLOY_TAG="$tag" docker compose \
    -f "$dir/compose.yaml" -f "$OVERLAY" \
    --env-file "$ENV_FILE" --project-directory "$dir" \
    -p "$PROJECT" "$@" 2>&1 | tee -a "$LOG"
}

snapshot() {
  local sha="$1" tmp
  tmp="$(mktemp -d "$RELEASES/.tmp.XXXXXX")"
  printf '%s snapshotting %s\n' "$(date -u +%FT%TZ)" "$sha" >> "$LOG"
  git -C "$REPO" archive --format=tar "$sha" | tar -x -C "$tmp"
  rm -rf "$RELEASES/$sha"
  mv "$tmp" "$RELEASES/$sha"
  echo "$RELEASES/$sha"
}

backup_db() {
  local sha="$1"
  if ! docker ps --format '{{.Names}}' | grep -q "^${PROJECT}-postgres-1$"; then
    log "no running staging DB yet; skipping pre-migrate dump"
    return 0
  fi
  local out="$BACKUPS/pre-${sha}-$(date -u +%Y%m%dT%H%M%SZ).sql.gz"
  local user db
  user="$(env_value POSTGRES_USER)"
  db="$(env_value POSTGRES_DB)"
  if DEPLOY_TAG="$sha" docker compose \
      -f "$RELEASES/$sha/compose.yaml" -f "$OVERLAY" \
      --env-file "$ENV_FILE" --project-directory "$RELEASES/$sha" \
      -p "$PROJECT" exec -T postgres pg_dump -U "$user" -d "$db" \
      | gzip > "$out"; then
    log "pre-migrate dump: $out"
  else
    log "ERROR: pre-migrate dump failed; aborting before migrations"
    rm -f "$out"
    return 1
  fi
}

# Fail closed: promote only when every latest CI check for $sha is successful.
ci_gate() {
  local sha="$1" remote slug
  remote="$(git -C "$REPO" remote get-url origin 2>/dev/null || true)"
  slug="$(printf '%s' "$remote" \
    | sed -E -e 's#^(https?://[^/]+/|git@[^:]+:)##' -e 's#\.git/?$##' -e 's#/$##')"
  if [[ -z "$slug" ]]; then
    log "CI gate: cannot derive owner/repo from origin; skipping $sha"
    return 1
  fi
  if ! command -v gh >/dev/null 2>&1; then
    log "CI gate: gh unavailable; skipping $sha"
    return 1
  fi
  local verdict
  if ! verdict="$(gh api "repos/$slug/commits/$sha/check-runs?per_page=100" --jq '
    [ .check_runs[]
      | {name, status, conclusion, at: (.started_at // "")}
    ]
    | group_by(.name)
    | map(sort_by(.at) | .[-1])
    | if length == 0 then "no checks"
      elif any(.status != "completed" or .conclusion != "success") then "failed checks"
      elif (map(select(.name == "typecheck")) | length) == 0 then "missing typecheck"
      elif (map(select(.name | startswith("test "))) | length) == 0 then "missing tests"
      else "ok" end
  ' 2>>"$LOG")"; then
    log "CI gate: check-runs API failed for $sha; skipping"
    return 1
  fi
  if [[ "$verdict" != ok ]]; then
    log "CI gate: $verdict for $sha; skipping"
    return 1
  fi
  log "CI gate: all checks passed for $sha"
}

health_ok() {
  local api panel landing worker
  api="$(env_value PUBLIC_URL)"
  panel="$(env_value CORS_ORIGINS | cut -d, -f1)"
  landing="$(env_value VITE_LANDING_URL)"
  curl -fsS --max-time 5 "${api:-http://localhost:3000}/health" >/dev/null 2>&1 || return 1
  curl -fsS --max-time 5 "${panel:-http://localhost:8080}/" >/dev/null 2>&1 || return 1
  curl -fsS --max-time 5 "${landing:-http://localhost:8081}/" >/dev/null 2>&1 || return 1
  worker="$(docker ps --filter "label=com.docker.compose.project=$PROJECT" \
    --filter 'label=com.docker.compose.service=worker' \
    --filter 'status=running' -q)"
  [[ -n "$worker" ]] || return 1
  # Regression guard: one .env must never leak dev mail/gating into main.
  [[ "$(docker exec "${PROJECT}-api-1" sh -c 'printf %s "$SIGNUP_ALLOWLIST"' 2>/dev/null || true)" \
     == "$(env_value STAGING_SIGNUP_ALLOWLIST)" ]] || return 1
  [[ "$(docker exec "${PROJECT}-worker-1" sh -c 'printf %s "$EMAIL_PROVIDER"' 2>/dev/null || true)" \
     == resend ]] || return 1
  return 0
}

wait_health() {
  local deadline=$((SECONDS + HEALTH_TIMEOUT))
  while (( SECONDS < deadline )); do
    if health_ok; then return 0; fi
    sleep 3
  done
  return 1
}

prune() {
  local keep_dirs=() d sha image
  while IFS= read -r d; do keep_dirs+=("$d"); done < <(
    find "$RELEASES" -mindepth 1 -maxdepth 1 -type d -printf '%T@ %p\n' \
      | sort -rn | head -n "$KEEP_RELEASES" | cut -d' ' -f2-
  )
  for d in "$RELEASES"/*; do
    [[ -d "$d" ]] || continue
    if ! printf '%s\n' "${keep_dirs[@]}" | grep -Fxq "$d"; then
      sha="$(basename "$d")"
      log "pruning release $sha"
      rm -rf "$d"
      for image in "${IMAGES[@]}"; do
        docker image rm "${image}:${sha}" >/dev/null 2>&1 || true
      done
    fi
  done
  find "$BACKUPS" -type f -name '*.sql.gz' -printf '%T@ %p\n' | sort -rn \
    | tail -n "+$((KEEP_BACKUPS + 1))" | cut -d' ' -f2- | xargs -r rm -f
}

take_over_ports() {
  # Stop dev watchers only after images build and the DB dump succeed.
  bash "$SCRIPT_DIR/stack.sh" dev:stop >/dev/null 2>&1 || true
  printf '%s\n' main > "$MODEFILE"
}

deploy() {
  local sha="$1" previous="$2" release mode_before
  mode_before="$(active_mode)"
  release="$(snapshot "$sha")"
  write_status building build "$sha" "$SUBJECT" "$mode_before"
  log "building images for $sha"
  if ! compose "$release" "$sha" build; then
    write_status failed build "$sha" "$SUBJECT" "$mode_before"
    log "build failed for $sha; previous deployment untouched"
    return 1
  fi
  if ! backup_db "$sha"; then
    write_status failed backup "$sha" "$SUBJECT" "$mode_before"
    log "backup failed for $sha; staging untouched, no ports taken, no migrations run"
    return 1
  fi
  take_over_ports
  write_status building start "$sha" "$SUBJECT" main
  log "starting $sha on the shared ports (migrations run before api/worker)"
  if ! compose "$release" "$sha" up -d --no-build --remove-orphans; then
    write_status failed start "$sha" "$SUBJECT" main
    log "stack start failed for $sha"
  else
    if wait_health; then
      printf '%s\n' "$sha" > "$LAST"
      printf '%s\n' main > "$MODEFILE"
      write_status ok deployed "$sha" "$SUBJECT" main
      log "deployed $sha; health ok"
      prune
      return 0
    fi
    write_status failed health "$sha" "$SUBJECT" main
    log "health check failed for $sha"
  fi
  if [[ -n "$previous" && -d "$RELEASES/$previous" ]]; then
    log "reverting to previous build $previous: schema is NOT reverted; a forward fix is required"
    compose "$RELEASES/$previous" "$previous" up -d --no-build --remove-orphans || true
  else
    log "no previous build to revert to"
  fi
  return 1
}

check() {
  local current deployed active api
  current="$(git -C "$REPO" rev-parse main)"
  deployed="$(cat "$LAST" 2>/dev/null || echo none)"
  active="$(active_mode)"
  printf 'mode:     %s\n' "$active"
  printf 'main:     %s\n' "$current"
  printf 'deployed: %s\n' "$deployed"
  if [[ "$active" == dev ]]; then
    api="$(env_value PUBLIC_URL)"
    if curl -fsS --max-time 3 "${api:-http://localhost:3000}/health" >/dev/null 2>&1; then
      echo 'health:   dev ok'
    else
      echo 'health:   dev DOWN'
    fi
  elif health_ok; then
    echo 'health:   main ok'
  else
    echo 'health:   main DOWN'
  fi
}

case "${1:-deploy}" in
  check) check; exit 0 ;;
  deploy|"") ;;
  force|takeover) FORCE=1 ;;
  *) printf 'usage: %s [deploy|takeover|force|check]\n' "$0" >&2; exit 2 ;;
esac

exec 9>"$STATE/deploy.lock"
if ! flock -n 9; then
  log "another deploy holds the lock; skipping this run"
  exit 0
fi

current="$(git -C "$REPO" rev-parse main)"
deployed="$(cat "$LAST" 2>/dev/null || echo '')"
SUBJECT="$(git -C "$REPO" log -1 --format=%s "$current" 2>/dev/null || echo unknown)"

if [[ "${FORCE:-0}" != 1 ]] && ! ci_gate "$current"; then
  exit 0
fi

if [[ "$current" == "$deployed" && "${FORCE:-0}" != 1 ]]; then
  if [[ "$(active_mode)" == dev ]]; then
    write_status ok dev "$current" "$SUBJECT" dev
    log "dev mode active; no staging takeover (sha unchanged)"
    exit 0
  fi
  if health_ok; then
    write_status ok unchanged "$current" "$SUBJECT" main
    log "no change ($current); stack healthy"
    exit 0
  fi
  write_status failed health "$current" "$SUBJECT" main
  log "no change ($current) but stack unhealthy; restarting"
  release="$RELEASES/$current"
  [[ -d "$release" ]] || release="$(snapshot "$current")"
  compose "$release" "$current" up -d --no-build --remove-orphans || true
  if wait_health; then
    printf '%s\n' main > "$MODEFILE"
    write_status ok recovered "$current" "$SUBJECT" main
    log "restart healthy"
  else
    write_status failed restart "$current" "$SUBJECT" main
    log "restart still unhealthy"
  fi
  exit 0
fi

log "main moved: ${deployed:-none} -> $current"
if deploy "$current" "$deployed"; then
  exit 0
fi
log "deployment of $current failed; cron will retry next tick"
exit 1
