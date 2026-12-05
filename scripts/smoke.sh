#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

P="${SMOKE_PROJECT:-temari-smoke}"
STEP="setup"
FAILED=0
EMAIL="smoke@temari.local"
SMOKE_TMP=$(mktemp -d)

fail() {
  local code=$?
  if [[ "$FAILED" == 1 ]]; then return; fi
  FAILED=1
  trap - ERR
  if [[ "$code" == 0 ]]; then code=1; fi
  echo "smoke failed at: ${STEP}${1:+ ($1)}" >&2
  echo "--- api logs (last 50 lines) ---" >&2
  docker compose -p "$P" logs --tail=50 api >&2 2>&1 || true
  echo "--- worker logs (last 50 lines) ---" >&2
  docker compose -p "$P" logs --tail=50 worker >&2 2>&1 || true
  exit "$code"
}

cleanup() {
  rm -f "$SMOKE_TMP"/twilio-*.status "$SMOKE_TMP"/*.json "$SMOKE_TMP"/*.headers 2>/dev/null || true
  rmdir "$SMOKE_TMP" 2>/dev/null || true
  docker compose -p "$P" --profile smoke down -v || true
}

# Dev worker prints `MAIL> {json}`; take the newest code for one address.
console_code() {
  local email="$1" line="" value="" deadline=$((SECONDS + 30))
  while (( SECONDS < deadline )); do
    line=$(docker compose -p "$P" logs worker 2>/dev/null \
      | grep -F 'MAIL> ' \
      | grep -F "\"to\":\"${email}\"" \
      | tail -1 || true)
    if [[ -n "$line" ]]; then break; fi
    sleep 1
  done
  if [[ -z "$line" ]]; then fail "OTP mail for ${email} not found in worker log"; fi
  value=$(printf '%s' "$line" | grep -o 'MAIL> .*' | cut -c7- \
    | jq -er '.text | match("[0-9]{6}").string' 2>/dev/null || true)
  if [[ ! "$value" =~ ^[0-9]{6}$ ]]; then fail "OTP code for ${email} not found in worker log"; fi
  printf '%s' "$value"
}

trap fail ERR
trap cleanup EXIT

STEP="env"
if [[ ! -f .env ]]; then cp -n .env.example .env; fi
# shellcheck disable=SC1091
source ./.env
: "${POSTGRES_USER:?POSTGRES_USER is required in .env}"
: "${POSTGRES_DB:?POSTGRES_DB is required in .env}"
# Dev mail provider: OTP codes are read from the worker log.
export EMAIL_PROVIDER=console
# Assistant needs a model id and a test BYOK key supplied by the caller.
# No hosted key exists in .env: smoke stores this one with secret.set.
export ASSISTANT_MODEL OPENAI_BASE_URL
# Smoke signs up with the gate open, whatever the local .env says.
export SIGNUP_ALLOWLIST=
# Webhook endpoints live on the compose network; only this smoke run allows them.
export WEBHOOK_ALLOW_PRIVATE=1

STEP="fresh project"
docker compose -p "$P" --profile smoke down -v

STEP="compose up"
export TWILIO_API_BASE="http://fake-twilio:3000"
up_args=(-d --build)
if docker compose up --help 2>/dev/null | grep -q -- '--wait'; then
  up_args+=(--wait)
fi
docker compose -p "$P" --profile smoke up "${up_args[@]}"

STEP="api /health"
health=""
deadline=$((SECONDS + 60))
while (( SECONDS < deadline )); do
  health=$(curl -sf http://localhost:3000/health 2>/dev/null || true)
  if [[ "$health" == '{"ok":true}' ]]; then break; fi
  sleep 1
done
if [[ "$health" != '{"ok":true}' ]]; then
  fail "expected {\"ok\":true}, got ${health:-<no response>}"
fi

STEP="waitlist.join"
curl -sf -X POST http://localhost:3000/v1/commands/waitlist.join \
  -H 'Content-Type: application/json' \
  -d "{\"email\":\"${EMAIL}\"}" >/dev/null

STEP="auth.otp_request"
curl -sf -X POST http://localhost:3000/v1/commands/auth.otp_request \
  -H 'Content-Type: application/json' \
  -d "{\"email\":\"${EMAIL}\"}" >/dev/null

STEP="console otp"
code=$(console_code "$EMAIL")

STEP="auth.otp_verify"
response=$(curl -sf -X POST http://localhost:3000/v1/commands/auth.otp_verify \
  -H 'Content-Type: application/json' \
  -d "{\"email\":\"${EMAIL}\",\"code\":\"${code}\",\"account\":{\"name\":\"Smoke Test\",\"country\":\"MX\",\"timezone\":\"America/Mexico_City\"}}")
account_id=$(jq -er '.account_id' <<<"$response")
api_key=$(jq -er '.api_key' <<<"$response")

if [[ -n "${ASSISTANT_BYOK_KEY:-}" && -n "${ASSISTANT_MODEL:-}" ]]; then
  STEP="secret.set"
  jq -n --arg key "${ASSISTANT_BYOK_KEY}" \
    '{provider: "openai", label: "assistant", value: $key}' > "$SMOKE_TMP/byok.json"
  chmod 600 "$SMOKE_TMP/byok.json"
  secret_id=$(curl -sf -X POST http://localhost:3000/v1/commands/secret.set \
    -H 'Content-Type: application/json' \
    -H "Authorization: Bearer ${api_key}" \
    --data-binary @"$SMOKE_TMP/byok.json" | jq -er '.secret_id')

  STEP="model_slot.set"
  jq -n --arg id "${secret_id}" --arg model "${ASSISTANT_MODEL}" \
    '{slot: "chat", secret_id: $id, model_id: $model}' > "$SMOKE_TMP/slot.json"
  curl -sf -X POST http://localhost:3000/v1/commands/model_slot.set \
    -H 'Content-Type: application/json' \
    -H "Authorization: Bearer ${api_key}" \
    --data-binary @"$SMOKE_TMP/slot.json" >/dev/null
fi

# Superuser queries: RLS is checked separately, as temari_app.
sql_value() {
  printf '%s;\n' "$1" | docker compose -p "$P" exec -T postgres \
    psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
    -v account_id="$account_id" -v record_id="${2:-}" \
    -v model="${ASSISTANT_MODEL:-}" -tA -f - 2>/dev/null \
    | tr -d '[:space:]' || true
}

STEP="outbox drain"
state=""
deadline=$((SECONDS + 15))
while (( SECONDS < deadline )); do
  state=$(docker compose -p "$P" exec -T postgres \
    psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc \
    "select count(*) filter (where type='temari.account.created.v1' and account_id='$account_id') > 0 and count(*) filter (where type='temari.auth.otp_requested.v1') > 0 and bool_and(status='done') from outbox" 2>/dev/null || true)
  state=$(printf '%s' "$state" | tr -d '[:space:]')
  if [[ "$state" == t ]]; then break; fi
  sleep 1
done
if [[ "$state" != t ]]; then
  fail "outbox state=${state:-<none>}"
fi

STEP="worker log"
worker_logs=$(docker compose -p "$P" logs worker)
if ! grep -q 'temari.account.created.v1' <<<"$worker_logs"; then
  fail "temari.account.created.v1 not found in worker logs"
fi

STEP="connection.create"
connection=$(curl -sf -X POST http://localhost:3000/v1/commands/connection.create \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer ${api_key}" \
  -d '{"source":"google_ads","name":"Smoke Google Ads"}')
connection_id=$(jq -er '.connection_id' <<<"$connection")
secret=$(jq -er '.secret' <<<"$connection")

STEP="google_ads webhook"
lead_payload=$(jq --arg key "$secret" '.google_key = $key' \
  packages/adapters/src/google-ads/fixtures/lead.json)
for attempt in first second; do
  status=$(printf '%s' "$lead_payload" | curl -s -o /dev/null -w '%{http_code}' \
    -X POST "http://localhost:3000/v1/inbound/google_ads/${connection_id}" \
    -H 'Content-Type: application/json' --data-binary @-)
  if [[ "$status" != 200 ]]; then
    fail "${attempt} webhook status=${status}"
  fi
done

STEP="inbound mapped"
state=""
deadline=$((SECONDS + 60))
while (( SECONDS < deadline )); do
  state=$(sql_value "
    select (select count(*) from inbound_records where account_id = :'account_id') = 1
       and (select count(*) from leads where account_id = :'account_id') = 1
       and (select count(*) from inbound_records
             where account_id = :'account_id' and status = 'mapped') = 1
       and (select count(*) from outbox
             where account_id = :'account_id'
               and type = 'temari.lead.ingested.v1') = 1")
  if [[ "$state" == t ]]; then break; fi
  sleep 1
done
if [[ "$state" != t ]]; then fail "inbound/lead/outbox state=${state:-<none>}"; fi

STEP="lead.ingest reinquiry"
reinquiry_body=$(jq -n '{
  name: "Ana L\u00f3pez",
  contacts: [
    {kind: "phone", value: "+52 55 1234 5678"},
    {kind: "email", value: "ana.work@example.com"}
  ],
  source: "api",
  source_ref: "smoke-reinquiry"
}')
reinquiry=$(curl -sf -X POST http://localhost:3000/v1/commands/lead.ingest \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer ${api_key}" \
  -d "$reinquiry_body")
created=$(jq -r '.created' <<<"$reinquiry")
if [[ "$created" != false ]]; then fail "expected created:false, got ${created:-<none>}"; fi
state=$(sql_value "
  select (select count(*) from leads where account_id = :'account_id') = 1
     and (select count(*) from outbox
           where account_id = :'account_id'
             and type = 'temari.lead.reinquired.v1') = 1")
if [[ "$state" != t ]]; then fail "reinquiry state=${state:-<none>}"; fi

STEP="google_ads no-contact webhook"
no_contact_payload=$(jq --arg key "$secret" '.google_key = $key' \
  packages/adapters/src/google-ads/fixtures/lead-no-contact.json)
status=$(printf '%s' "$no_contact_payload" | curl -s -o /dev/null -w '%{http_code}' \
  -X POST "http://localhost:3000/v1/inbound/google_ads/${connection_id}" \
  -H 'Content-Type: application/json' --data-binary @-)
if [[ "$status" != 200 ]]; then fail "no-contact webhook status=${status}"; fi
dedup_key=$(jq -r '.lead_id' packages/adapters/src/google-ads/fixtures/lead-no-contact.json)
no_contact_id=$(sql_value "select id::text from inbound_records
  where account_id = :'account_id' and dedup_key = :'record_id'" "$dedup_key")
if [[ -z "$no_contact_id" ]]; then fail "no-contact inbound record not found"; fi

STEP="inbound blocked"
state=""
deadline=$((SECONDS + 60))
while (( SECONDS < deadline )); do
  state=$(sql_value "select status from inbound_records where id = :'record_id'" "$no_contact_id")
  if [[ "$state" == blocked ]]; then break; fi
  sleep 1
done
if [[ "$state" != blocked ]]; then fail "no-contact status=${state:-<none>}"; fi
blocked_events=$(sql_value "
  select count(*) from outbox
  where account_id = :'account_id' and type = 'temari.inbound.blocked.v1'
    and envelope->'data'->>'inbound_record_id' = :'record_id'" "$no_contact_id")
if [[ "$blocked_events" != 1 ]]; then
  fail "expected 1 blocked event, got ${blocked_events:-<none>}"
fi

STEP="inbound.replay"
replay=$(curl -sf -X POST http://localhost:3000/v1/commands/inbound.replay \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer ${api_key}" \
  -d "{\"inbound_record_id\":\"${no_contact_id}\"}")
status=$(jq -r '.status' <<<"$replay")
if [[ "$status" != received ]]; then fail "replay status=${status:-<none>}"; fi

state=""
seen_received=""
deadline=$((SECONDS + 30))
while (( SECONDS < deadline )); do
  state=$(sql_value "select status from inbound_records where id = :'record_id'" "$no_contact_id")
  received_events=$(sql_value "
    select count(*) from outbox
    where account_id = :'account_id' and type = 'temari.inbound.received.v1'
      and subject = 'inbound_record/' || :'record_id'" "$no_contact_id")
  if [[ "$state" == received || "$received_events" == 2 ]]; then seen_received=1; fi
  blocked_events=$(sql_value "
    select count(*) from outbox
    where account_id = :'account_id' and type = 'temari.inbound.blocked.v1'
      and envelope->'data'->>'inbound_record_id' = :'record_id'" "$no_contact_id")
  if [[ -n "$seen_received" && "$state" == blocked && "$blocked_events" == 2 ]]; then break; fi
  sleep 0.2
done
if [[ "$state" != blocked || -z "$seen_received" || "$blocked_events" != 2 ]]; then
  fail "replay cycle: status=${state:-<none>} received=${received_events:-<none>} blocked=${blocked_events:-<none>}"
fi

STEP="rls fail-closed"
visible=$(docker compose -p "$P" exec -T -e PGPASSWORD="$APP_DB_PASSWORD" postgres \
  psql -U temari_app -d "$POSTGRES_DB" -tAc 'select count(*) from leads' 2>/dev/null \
  | tr -d '[:space:]' || true)
if [[ "$visible" != 0 ]]; then
  fail "leads visible without app.account_id: ${visible:-<none>}"
fi
visible=$(docker compose -p "$P" exec -T -e PGPASSWORD="$APP_DB_PASSWORD" postgres \
  psql -U temari_app -d "$POSTGRES_DB" -tAc 'select count(*) from account_secrets' 2>/dev/null \
  | tr -d '[:space:]' || true)
if [[ "$visible" != 0 ]]; then
  fail "account secrets visible without app.account_id: ${visible:-<none>}"
fi
visible=$(printf "set app.account_id = :'account_id';\nselect count(*) from leads;\n" \
  | docker compose -p "$P" exec -T -e PGPASSWORD="$APP_DB_PASSWORD" postgres \
    psql -q -U temari_app -d "$POSTGRES_DB" -v account_id="$account_id" -tA -f - 2>/dev/null \
    | tr -d '[:space:]' || true)
if [[ "$visible" != 1 ]]; then
  fail "leads visible with app.account_id: ${visible:-<none>}"
fi

STEP="outbox all done"
state=""
deadline=$((SECONDS + 60))
while (( SECONDS < deadline )); do
  state=$(sql_value "select count(*) > 0 and bool_and(status = 'done') from outbox")
  if [[ "$state" == t ]]; then break; fi
  sleep 1
done
if [[ "$state" != t ]]; then fail "outbox state=${state:-<none>}"; fi

STEP="static sites"
for url in http://localhost:8080 http://localhost:8081; do
  html=$(curl -sf "$url") || fail "no response from $url"
  if ! grep -qi '<html' <<<"$html"; then fail "$url did not return HTML"; fi
done

STEP="twilio helpers"
public_url="${PUBLIC_URL:-http://localhost:3000}"
public_url="${public_url%/}"
fake_url="http://localhost:8026"
twilio_sid="AC$(printf '%032d' 1)"
twilio_token="smoke-twilio-token"
twilio_number="+15551234567"

# Twilio signs the public URL plus every form value in parameter-name order.
twilio_signature() {
  local url="$1" base
  shift
  base="$url"
  while (( $# >= 2 )); do
    base+="$1$2"
    shift 2
  done
  printf '%s' "$base" | openssl dgst -sha1 -hmac "$twilio_token" -binary \
    | base64 | tr -d '\n'
}

twilio_form_post() {
  local path="$1" signature="$2"
  shift 2
  curl -s -o /dev/null -w '%{http_code}' \
    -X POST "http://localhost:3000${path}" \
    -H "X-Twilio-Signature: ${signature}" "$@"
}

wait_sql() {
  local label="$1" query="$2" timeout="${3:-30}" record_id="${4:-}" state=""
  local deadline=$((SECONDS + timeout))
  while (( SECONDS < deadline )); do
    state=$(sql_value "$query" "$record_id")
    if [[ "$state" == t ]]; then return 0; fi
    sleep 0.2
  done
  fail "$label state=${state:-<none>}"
}

fake_count() {
  curl -sf "$fake_url/requests" 2>/dev/null | jq -r 'length' 2>/dev/null || true
}

wait_fake_count() {
  local label="$1" expected="$2" count=""
  local deadline=$((SECONDS + 30))
  while (( SECONDS < deadline )); do
    count=$(fake_count)
    if [[ "$count" == "$expected" ]]; then return 0; fi
    sleep 0.2
  done
  fail "$label fake requests=${count:-<none>}"
}

# When the assistant is enabled, its replies share fake-twilio with human sends.
wait_fake_count_at_least() {
  local label="$1" minimum="$2" count=""
  local deadline=$((SECONDS + 30))
  while (( SECONDS < deadline )); do
    count=$(fake_count)
    if [[ -n "$count" ]] && (( count >= minimum )); then return 0; fi
    sleep 0.2
  done
  fail "$label fake requests=${count:-<none>} (expected at least $minimum)"
}

STEP="fake-twilio"
requests=""
deadline=$((SECONDS + 30))
while (( SECONDS < deadline )); do
  requests=$(curl -sf "$fake_url/requests" 2>/dev/null || true)
  if [[ -n "$requests" ]]; then break; fi
  sleep 1
done
if [[ "$(jq -r 'length' <<<"${requests:-[]}" 2>/dev/null)" != 0 ]]; then
  fail "fake-twilio not ready"
fi

STEP="connection.connect_twilio"
lead_id=$(sql_value "select id::text from leads where account_id = :'account_id' limit 1")
lead_phone=$(sql_value "select value from lead_contacts
  where account_id = :'account_id' and kind = 'phone' and is_primary limit 1")
if [[ -z "$lead_id" || -z "$lead_phone" ]]; then fail "smoke lead not found"; fi
connection=$(curl -sf -X POST http://localhost:3000/v1/commands/connection.connect_twilio \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer ${api_key}" \
  -d "{\"name\":\"Smoke Twilio\",\"account_sid\":\"${twilio_sid}\",\"auth_token\":\"${twilio_token}\",\"whatsapp_from\":\"${twilio_number}\"}")
twilio_connection_id=$(jq -er '.connection_id' <<<"$connection")

STEP="twilio inbound"
inbound_path="/v1/inbound/twilio/${twilio_connection_id}"
inbound_sid="SM$(printf '%032d' 2)"
inbound_sig=$(twilio_signature "${public_url}${inbound_path}" \
  AccountSid "$twilio_sid" Body "Hola" \
  From "whatsapp:${lead_phone}" MessageSid "$inbound_sid")
status=$(twilio_form_post "$inbound_path" "$inbound_sig" \
  --data-urlencode "AccountSid=${twilio_sid}" \
  --data-urlencode 'Body=Hola' \
  --data-urlencode "From=whatsapp:${lead_phone}" \
  --data-urlencode "MessageSid=${inbound_sid}")
if [[ "$status" != 200 ]]; then fail "twilio inbound status=${status:-<none>}"; fi
wait_sql "twilio inbound" "
  select (select count(*) from messages
            where account_id = :'account_id' and direction = 'inbound' and body = 'Hola') = 1
     and (select count(*) from conversations
            where account_id = :'account_id' and last_inbound_at is not null) = 1"

STEP="message.send"
sent=$(curl -sf -X POST http://localhost:3000/v1/commands/message.send \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer ${api_key}" \
  -d "{\"lead_id\":\"${lead_id}\",\"channel\":\"whatsapp\",\"connection_id\":\"${twilio_connection_id}\",\"body\":\"Hola desde Temari\"}")
message_id=$(jq -er '.message_id' <<<"$sent")
wait_fake_count_at_least "twilio send" 1
wait_sql "twilio send" "select status = 'sent' and provider_message_id like 'SM%' from messages where id = '$message_id'"
requests=$(curl -sf "$fake_url/requests")
# An assistant reply may be an earlier request; find the human message by body.
if [[ "$(jq -r --arg body 'Hola desde Temari' '.[] | select(.body.Body == $body) | .body.To' <<<"$requests" | head -1)" != "whatsapp:${lead_phone}" ]]; then
  fail "fake-twilio got the wrong recipient"
fi
if [[ "$(jq -r --arg body 'Hola desde Temari' '.[] | select(.body.Body == $body) | .body.From' <<<"$requests" | head -1)" != "whatsapp:${twilio_number}" ]]; then
  fail "fake-twilio got the wrong sender"
fi
if grep -qi -- "$twilio_token" <<<"$requests"; then fail "fake-twilio echoed auth"; fi
provider_sid=$(sql_value "select provider_message_id from messages where id = '$message_id'")
if [[ ! "$provider_sid" =~ ^SM[0-9a-f]{32}$ ]]; then fail "unexpected provider sid=${provider_sid:-<none>}"; fi

STEP="twilio status callback"
status_path="/v1/inbound/twilio/${twilio_connection_id}/status"
status_sig=$(twilio_signature "${public_url}${status_path}" \
  AccountSid "$twilio_sid" MessageSid "$provider_sid" MessageStatus delivered)
status=$(twilio_form_post "$status_path" "$status_sig" \
  --data-urlencode "AccountSid=${twilio_sid}" \
  --data-urlencode "MessageSid=${provider_sid}" \
  --data-urlencode "MessageStatus=delivered")
if [[ "$status" != 200 ]]; then fail "twilio status status=${status:-<none>}"; fi
wait_sql "delivered" "select status = 'delivered' from messages where id = '$message_id'"

STEP="twilio opt-out intent"
baja_sid="SM$(printf '%032d' 3)"
baja_sig=$(twilio_signature "${public_url}${inbound_path}" \
  AccountSid "$twilio_sid" Body "BAJA" \
  From "whatsapp:${lead_phone}" MessageSid "$baja_sid")
status=$(twilio_form_post "$inbound_path" "$baja_sig" \
  --data-urlencode "AccountSid=${twilio_sid}" \
  --data-urlencode 'Body=BAJA' \
  --data-urlencode "From=whatsapp:${lead_phone}" \
  --data-urlencode "MessageSid=${baja_sid}")
if [[ "$status" != 200 ]]; then fail "twilio BAJA status=${status:-<none>}"; fi
wait_sql "opt-out intent" "
  select exists (select 1 from conversations
            where account_id = :'account_id' and opt_out_requested_at is not null)
     and exists (select 1 from outbox
            where account_id = :'account_id'
              and type = 'temari.lead.opt_out_requested.v1'
              and envelope->'data'->>'lead_id' = '$lead_id')"

STEP="human send with opt-out intent"
human=$(curl -sf -X POST http://localhost:3000/v1/commands/message.send \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer ${api_key}" \
  -d "{\"lead_id\":\"${lead_id}\",\"channel\":\"whatsapp\",\"connection_id\":\"${twilio_connection_id}\",\"body\":\"Entendido\"}")
human_message_id=$(jq -er '.message_id' <<<"$human")
wait_fake_count_at_least "human send" 2
wait_sql "human send" "select status = 'sent' from messages where id = '$human_message_id'"
requests=$(curl -sf "$fake_url/requests")
if grep -qi -- "$twilio_token" <<<"$requests"; then fail "fake-twilio echoed auth"; fi

STEP="lead.opt_out"
opt_out=$(curl -sf -X POST http://localhost:3000/v1/commands/lead.opt_out \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer ${api_key}" \
  -d "{\"lead_id\":\"${lead_id}\"}")
if [[ "$(jq -r '.lead_id' <<<"$opt_out")" != "$lead_id" ]]; then fail "lead.opt_out failed"; fi
status=$(curl -s -o "$SMOKE_TMP/opt-out-send.json" -w '%{http_code}' \
  -X POST http://localhost:3000/v1/commands/message.send \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer ${api_key}" \
  -d "{\"lead_id\":\"${lead_id}\",\"channel\":\"whatsapp\",\"connection_id\":\"${twilio_connection_id}\",\"body\":\"No deberia enviarse\"}")
if [[ "$status" != 422 ]] \
  || [[ "$(jq -r '.reason' "$SMOKE_TMP/opt-out-send.json")" != opted_out ]]; then
  fail "send after opt_out status=${status:-<none>}"
fi

STEP="twilio concurrent inbound"
new_phone="+525512345699"
concurrent_sid1="SM$(printf '%032d' 11)"
concurrent_sid2="SM$(printf '%032d' 12)"
for n in 1 2; do
  if (( n == 1 )); then sid="$concurrent_sid1"; else sid="$concurrent_sid2"; fi
  body="Hola ${n}"
  sig=$(twilio_signature "${public_url}${inbound_path}" \
    AccountSid "$twilio_sid" Body "$body" \
    From "whatsapp:${new_phone}" MessageSid "$sid")
  curl -s -o /dev/null -w '%{http_code}' \
    -X POST "http://localhost:3000${inbound_path}" \
    -H "X-Twilio-Signature: ${sig}" \
    --data-urlencode "AccountSid=${twilio_sid}" \
    --data-urlencode "Body=${body}" \
    --data-urlencode "From=whatsapp:${new_phone}" \
    --data-urlencode "MessageSid=${sid}" \
    > "$SMOKE_TMP/twilio-${n}.status" &
done
wait
status1=$(<"$SMOKE_TMP/twilio-1.status")
status2=$(<"$SMOKE_TMP/twilio-2.status")
if [[ "$status1" != 200 || "$status2" != 200 ]]; then
  fail "concurrent inbound statuses=${status1:-<none>}/${status2:-<none>}"
fi
concurrent_state=""
deadline=$((SECONDS + 60))
while (( SECONDS < deadline )); do
  lead_count=$(sql_value "select count(*) from leads l
    join lead_contacts lc on lc.lead_id = l.id
    where l.account_id = :'account_id' and lc.value = :'record_id'" "$new_phone")
  message_count=$(sql_value "select count(*) from messages m
    join conversations c on c.id = m.conversation_id
    where c.account_id = :'account_id' and c.lead_address = :'record_id'
      and m.direction = 'inbound'" "$new_phone")
  if [[ "$lead_count" == 1 && "$message_count" == 2 ]]; then
    concurrent_state=ok
    break
  fi
  sleep 0.2
done
if [[ "$concurrent_state" != ok ]]; then
  fail "concurrent inbound leads=${lead_count:-<none>} messages=${message_count:-<none>}"
fi

STEP="M2 outbox all done"
wait_sql "M2 outbox" "select count(*) > 0 and bool_and(status = 'done') from outbox" 60

# The assistant uses the real OpenAI endpoint when a model and key are configured.
# Without them the worker skips assistant jobs, so those steps are not asserted.
if [[ -n "${ASSISTANT_MODEL:-}" && -n "${ASSISTANT_BYOK_KEY:-}" ]]; then

STEP="assistant inbound"
# Create the lead first and let first contact settle: its failed welcome template is
# ignored by the reply gate, and no human reply can race ahead of this inbound.
assistant_phone='+525512345701'
assistant_created=$(curl -sf -X POST http://localhost:3000/v1/commands/lead.ingest \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer ${api_key}" \
  -d '{"name":"Prueba Asistente","contacts":[{"kind":"phone","value":"+525512345701"}],"source":"api","source_ref":"smoke-assistant"}')
assistant_lead_id=$(jq -er '.lead_id' <<<"$assistant_created")
wait_sql "first contact settled" "
  select exists (select 1 from outbox
    where account_id = :'account_id'
      and type = 'temari.lead.ingested.v1'
      and subject = 'lead/' || :'record_id'
      and envelope->'data'->>'lead_id' = :'record_id'
      and status = 'done')" 60 "$assistant_lead_id"
assistant_sid="SM$(printf '%032d' 14)"
assistant_sig=$(twilio_signature "${public_url}${inbound_path}" \
  AccountSid "$twilio_sid" Body 'Hola, busco un piso' \
  From "whatsapp:${assistant_phone}" MessageSid "$assistant_sid")
status=$(twilio_form_post "$inbound_path" "$assistant_sig" \
  --data-urlencode "AccountSid=${twilio_sid}" \
  --data-urlencode 'Body=Hola, busco un piso' \
  --data-urlencode "From=whatsapp:${assistant_phone}" \
  --data-urlencode "MessageSid=${assistant_sid}")
if [[ "$status" != 200 ]]; then fail "assistant inbound status=${status:-<none>}"; fi

STEP="assistant model call"
wait_sql "assistant model call" "
  select count(*) > 0 from model_calls
   where account_id = :'account_id' and lead_id = :'record_id'
     and model = :'model' and outcome = 'ok'" 120 "$assistant_lead_id"

STEP="assistant reply"
wait_sql "assistant reply" "
  select exists (select 1 from messages m
                   join conversations c on c.id = m.conversation_id
                 where m.account_id = :'account_id' and c.lead_id = :'record_id'
                   and m.direction = 'outbound'
                   and m.sent_by->>'type' = 'assistant'
                   and m.status = 'sent')" 120 "$assistant_lead_id"
requests=$(curl -sf "$fake_url/requests")
if [[ "$(jq -r --arg to "whatsapp:${assistant_phone}" \
  'any(.[]; .body.To == $to and (.body.Body // "") != "")' <<<"$requests")" != true ]]; then
  fail "fake-twilio never got the assistant reply"
fi

STEP="assistant lease released"
wait_sql "assistant lease" "
  select assistant_run_id is null from leads where id = :'record_id'" 30 "$assistant_lead_id"

STEP="assistant handoff"
handoff_phone='+525512345700'
handoff=$(curl -sf -X POST http://localhost:3000/v1/commands/lead.ingest \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer ${api_key}" \
  -d '{"name":"Prueba Handoff","contacts":[{"kind":"phone","value":"+525512345700"}],"source":"api","source_ref":"smoke-handoff"}')
handoff_lead_id=$(jq -er '.lead_id' <<<"$handoff")
handoff_result=$(curl -sf -X POST http://localhost:3000/v1/commands/lead.handoff \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer ${api_key}" \
  -d "{\"lead_id\":\"${handoff_lead_id}\",\"reason\":\"smoke handoff\"}")
if [[ "$(jq -r '.lead_id' <<<"$handoff_result")" != "$handoff_lead_id" ]]; then
  fail "lead.handoff failed"
fi
before_calls=$(sql_value "select count(*) from model_calls
  where account_id = :'account_id' and lead_id = :'record_id'" "$handoff_lead_id")
if [[ "$before_calls" != 0 ]]; then fail "handoff lead had ${before_calls:-<none>} model calls before inbound"; fi
handoff_sid="SM$(printf '%032d' 15)"
handoff_sig=$(twilio_signature "${public_url}${inbound_path}" \
  AccountSid "$twilio_sid" Body 'Seguimos?' \
  From "whatsapp:${handoff_phone}" MessageSid "$handoff_sid")
status=$(twilio_form_post "$inbound_path" "$handoff_sig" \
  --data-urlencode "AccountSid=${twilio_sid}" \
  --data-urlencode 'Body=Seguimos?' \
  --data-urlencode "From=whatsapp:${handoff_phone}" \
  --data-urlencode "MessageSid=${handoff_sid}")
if [[ "$status" != 200 ]]; then fail "handoff inbound status=${status:-<none>}"; fi
wait_sql "handoff inbound drained" "
  select exists (select 1 from outbox
           where account_id = :'account_id'
             and type = 'temari.message.received.v1'
             and envelope->'data'->>'lead_id' = :'record_id')
     and not exists (select 1 from outbox
           where account_id = :'account_id' and status <> 'done'
             and (envelope->'data'->>'lead_id' = :'record_id'
                  or subject = 'lead/' || :'record_id'))" 60 "$handoff_lead_id"
after_calls=$(sql_value "select count(*) from model_calls
  where account_id = :'account_id' and lead_id = :'record_id'" "$handoff_lead_id")
if [[ "$after_calls" != 0 ]]; then fail "handoff lead got ${after_calls:-<none>} model calls"; fi

else
  echo "smoke: assistant steps skipped (set ASSISTANT_MODEL and ASSISTANT_BYOK_KEY to test the live model)"
fi

STEP="panel waitlist"
panel_email="panel-smoke@ejemplo.test"
curl -sf -X POST http://localhost:3000/v1/commands/waitlist.join \
  -H 'Content-Type: application/json' \
  -d "{\"email\":\"${panel_email}\"}" >/dev/null

STEP="panel otp request"
curl -sf -X POST http://localhost:3000/v1/commands/auth.otp_request \
  -H 'Content-Type: application/json' \
  -d "{\"email\":\"${panel_email}\"}" >/dev/null
panel_code=$(console_code "$panel_email")

STEP="panel session"
status=$(curl -s -o "$SMOKE_TMP/panel-session.json" -D "$SMOKE_TMP/panel-session.headers" \
  -w '%{http_code}' -X POST http://localhost:3000/v1/commands/auth.otp_verify \
  -H 'Content-Type: application/json' -H 'Origin: http://localhost:8080' \
  -d "{\"email\":\"${panel_email}\",\"code\":\"${panel_code}\",\"session\":true,\"account\":{\"name\":\"Smoke Panel\",\"country\":\"MX\",\"timezone\":\"America/Mexico_City\"}}")
if [[ "$status" != 200 ]]; then fail "panel session status=${status:-<none>}"; fi
set_cookie=$(grep -i '^set-cookie:.*tmr_session=' "$SMOKE_TMP/panel-session.headers" | head -1 || true)
if [[ -z "$set_cookie" ]]; then fail "panel session has no tmr_session cookie"; fi
if ! grep -qi 'HttpOnly' <<<"$set_cookie"; then fail "panel session cookie is not HttpOnly"; fi
cookie=$(grep -oi 'tmr_session=[^;]*' <<<"$set_cookie" | head -1 || true)
if [[ "$cookie" != tmr_session=tmr_* ]]; then fail "panel cookie=${cookie:-<none>}"; fi
if jq -e 'has("api_key")' "$SMOKE_TMP/panel-session.json" >/dev/null; then
  fail "panel session body leaked api_key"
fi
panel_account_id=$(jq -er '.account_id' "$SMOKE_TMP/panel-session.json")

STEP="panel queries"
status=$(curl -s -o "$SMOKE_TMP/account-me.json" -w '%{http_code}' \
  -X POST http://localhost:3000/v1/queries/account.me \
  -H 'Content-Type: application/json' -H "Cookie: ${cookie}" \
  -H 'Origin: http://localhost:8080' -d '{}')
if [[ "$status" != 200 ]] || [[ "$(jq -r '.account.id' "$SMOKE_TMP/account-me.json")" != "$panel_account_id" ]]; then
  fail "account.me status=${status:-<none>}"
fi
# A panel session signs into its own Account, so give it a lead to list.
panel_lead=$(curl -sf -X POST http://localhost:3000/v1/commands/lead.ingest \
  -H 'Content-Type: application/json' -H "Cookie: ${cookie}" \
  -H 'Origin: http://localhost:8080' \
  -d '{"name":"Panel Smoke","contacts":[{"kind":"phone","value":"+525512345703"}],"source":"api","source_ref":"smoke-panel-session"}')
panel_lead_id=$(jq -er '.lead_id' <<<"$panel_lead")
status=$(curl -s -o "$SMOKE_TMP/lead-list.json" -w '%{http_code}' \
  -X POST http://localhost:3000/v1/queries/lead.list \
  -H 'Content-Type: application/json' -H "Cookie: ${cookie}" \
  -H 'Origin: http://localhost:8080' -d '{}')
if [[ "$status" != 200 ]] \
  || [[ "$(jq -r --arg id "$panel_lead_id" 'any(.items[]; .id == $id)' "$SMOKE_TMP/lead-list.json")" != true ]]; then
  fail "lead.list status=${status:-<none>}"
fi
for query in account.me lead.list; do
  status=$(curl -s -o /dev/null -w '%{http_code}' \
    -X POST "http://localhost:3000/v1/queries/${query}" \
    -H 'Content-Type: application/json' -H "Cookie: ${cookie}" -d '{}')
  if [[ "$status" != 401 ]]; then fail "${query} without Origin status=${status:-<none>}"; fi
done

STEP="panel lead drained"
wait_sql "panel lead ingested" "
  select exists (select 1 from outbox
    where type = 'temari.lead.ingested.v1'
      and subject = 'lead/' || :'record_id' and status = 'done')" 60 "$panel_lead_id"

STEP="fake-webhook"
requests=""
deadline=$((SECONDS + 30))
while (( SECONDS < deadline )); do
  requests=$(curl -sf http://localhost:8028/requests 2>/dev/null || true)
  if [[ -n "$requests" ]] && [[ "$(jq -r 'length' <<<"$requests" 2>/dev/null || true)" == 0 ]]; then break; fi
  sleep 1
done
if [[ "$(jq -r 'length' <<<"${requests:-[]}" 2>/dev/null || true)" != 0 ]]; then
  fail "fake-webhook not ready"
fi

STEP="webhook.create"
subscription=$(curl -sf -X POST http://localhost:3000/v1/commands/webhook.create \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer ${api_key}" \
  -d '{"url":"http://fake-webhook:3000/hook","event_types":["temari.lead.ingested.v1"]}')
webhook_secret=$(jq -er '.secret' <<<"$subscription")
if [[ "$webhook_secret" != whsec_* ]]; then fail "unexpected webhook secret"; fi

STEP="webhook delivery"
webhook_lead=$(curl -sf -X POST http://localhost:3000/v1/commands/lead.ingest \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer ${api_key}" \
  -d '{"name":"Webhook Smoke","contacts":[{"kind":"phone","value":"+525512345704"}],"source":"api","source_ref":"smoke-webhook"}')
webhook_lead_id=$(jq -er '.lead_id' <<<"$webhook_lead")
requests=""
count=""
deadline=$((SECONDS + 30))
while (( SECONDS < deadline )); do
  requests=$(curl -sf http://localhost:8028/requests 2>/dev/null || true)
  count=$(jq -r 'length' <<<"${requests:-[]}" 2>/dev/null || true)
  if [[ "$count" =~ ^[0-9]+$ ]] && (( count >= 1 )); then break; fi
  sleep 0.5
done
if [[ ! "$count" =~ ^[0-9]+$ ]] || (( count < 1 )); then
  fail "fake-webhook requests=${count:-<none>}"
fi
delivery=$(jq -c --arg lead "$webhook_lead_id" \
  '.[] | select(.body | fromjson | .type == "temari.lead.ingested.v1" and .data.lead_id == $lead)' \
  <<<"$requests" | head -1 || true)
if [[ -z "$delivery" ]]; then fail "webhook delivery for ${webhook_lead_id} not found"; fi
webhook_id=$(jq -r '.headers["webhook-id"] // empty' <<<"$delivery")
webhook_timestamp=$(jq -r '.headers["webhook-timestamp"] // empty' <<<"$delivery")
signature=$(jq -r '.headers["webhook-signature"] // empty' <<<"$delivery")
raw_body=$(jq -r '.body' <<<"$delivery")
envelope_id=$(jq -r '.body | fromjson | .id' <<<"$delivery")
if [[ -z "$webhook_id" || "$webhook_id" != "$envelope_id" ]]; then
  fail "webhook-id=${webhook_id:-<none>} envelope id=${envelope_id:-<none>}"
fi
outbox_id=$(sql_value "
  select envelope->>'id' from outbox
  where account_id = :'account_id' and type = 'temari.lead.ingested.v1'
    and subject = 'lead/' || :'record_id'" "$webhook_lead_id")
if [[ "$webhook_id" != "$outbox_id" ]]; then
  fail "webhook-id=${webhook_id:-<none>} outbox id=${outbox_id:-<none>}"
fi
if [[ "$(jq -r '.body | fromjson | .data.lead_id' <<<"$delivery")" != "$webhook_lead_id" ]]; then
  fail "webhook envelope lead mismatch"
fi
expected_signature=$(
  WEBHOOK_ID="$webhook_id" WEBHOOK_TS="$webhook_timestamp" \
  WEBHOOK_SECRET="$webhook_secret" WEBHOOK_BODY="$raw_body" \
  node -e '
    const { createHmac } = require("node:crypto");
    const key = Buffer.from(process.env.WEBHOOK_SECRET.replace(/^whsec_/, ""), "base64");
    const signed = `${process.env.WEBHOOK_ID}.${process.env.WEBHOOK_TS}.${process.env.WEBHOOK_BODY}`;
    process.stdout.write(createHmac("sha256", key).update(signed).digest("base64"));
  '
)
if [[ "$signature" != "v1,${expected_signature}" ]]; then
  fail "webhook signature=${signature:-<none>} expected=v1,${expected_signature}"
fi

STEP="panel logout"
status=$(curl -s -o /dev/null -w '%{http_code}' \
  -X POST http://localhost:3000/v1/commands/auth.logout \
  -H 'Content-Type: application/json' -H "Cookie: ${cookie}" \
  -H 'Origin: http://localhost:8080' -d '{}')
if [[ "$status" != 200 ]]; then fail "logout status=${status:-<none>}"; fi
status=$(curl -s -o /dev/null -w '%{http_code}' \
  -X POST http://localhost:3000/v1/queries/account.me \
  -H 'Content-Type: application/json' -H "Cookie: ${cookie}" \
  -H 'Origin: http://localhost:8080' -d '{}')
if [[ "$status" != 401 ]]; then fail "account.me after logout status=${status:-<none>}"; fi

echo "smoke ok"
