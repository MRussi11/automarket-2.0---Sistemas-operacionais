#!/usr/bin/env bash
# Funções compartilhadas pelos scripts de demonstração (F1..F8).
# Requisitos no host: bash, curl, docker compose. (Sem jq/python.)
set -u

cd "$(dirname "${BASH_SOURCE[0]}")/.."
[ -f .env ] && set -a && . ./.env && set +a

VEHICLES_URL="${VEHICLES_URL:-http://localhost:8081}"
NEGOTIATIONS_URL="${NEGOTIATIONS_URL:-http://localhost:8082}"
NOTIFICATIONS_URL="${NOTIFICATIONS_URL:-http://localhost:8083}"
RESERVATIONS_URL="${RESERVATIONS_URL:-http://localhost:8084}"
RABBIT_API="${RABBIT_API:-http://localhost:15672/api}"
RABBIT_AUTH="${RABBITMQ_USER:-guest}:${RABBITMQ_PASS:-guest}"
EXCHANGE="${EVENTS_EXCHANGE:-automarket.events}"
DLQ="${DLQ_NAME:-automarket.dlq}"

C_T='\033[1;36m'; C_OK='\033[1;32m'; C_ERR='\033[1;31m'; C_0='\033[0m'
title() { printf "\n${C_T}==== %s ====${C_0}\n" "$*"; }
info()  { printf "  -> %s\n" "$*"; }
ok()    { printf "${C_OK}  [OK] %s${C_0}\n" "$*"; }
fail()  { printf "${C_ERR}  [FALHOU] %s${C_0}\n" "$*"; }
uuid()  { cat /proc/sys/kernel/random/uuid 2>/dev/null || printf '%04x%04x-%04x-4%03x-a%03x-%04x%04x%04x\n' $RANDOM $RANDOM $RANDOM $((RANDOM%4096)) $((RANDOM%4096)) $RANDOM $RANDOM $RANDOM; }
now_iso() { date -u +%Y-%m-%dT%H:%M:%SZ; }

# jget CHAVE  -> primeiro valor string "CHAVE":"valor" do JSON lido no stdin
jget() { grep -o "\"$1\":\"[^\"]*\"" | head -1 | cut -d'"' -f4; }
# jnum CHAVE  -> primeiro valor numérico
jnum() { grep -o "\"$1\":[0-9][0-9]*" | head -1 | cut -d':' -f2; }

wait_http() { # wait_http URL [segundos]
  local url="$1" max="${2:-120}" i=0
  until curl -sf "$url" >/dev/null 2>&1; do
    i=$((i+2)); [ "$i" -ge "$max" ] && { fail "timeout aguardando $url"; return 1; }
    sleep 2
  done
}

# Recria um serviço com variáveis sobrescritas: restart_with SERVICO "VAR=valor ..."
restart_with() {
  local svc="$1"; shift
  info "Recriando $svc com: ${*:-(valores padrão do .env)}"
  env "$@" docker compose up -d --no-deps "$svc" >/dev/null 2>&1
}

register_user() { # register_user prefixo -> imprime "TOKEN ID"
  local email="$1_$(uuid | cut -c1-8)@furb.br" resp
  resp=$(curl -sf -X POST "$VEHICLES_URL/api/auth/register" -H 'Content-Type: application/json' \
    -d "{\"name\":\"$1\",\"email\":\"$email\",\"password\":\"senha123\",\"phone\":\"47999990000\"}")
  echo "$(echo "$resp" | jget token) $(echo "$resp" | jget id)"
}

create_vehicle() { # create_vehicle TOKEN MARCA MODELO PRECO -> imprime id
  curl -sf -X POST "$VEHICLES_URL/api/vehicles" -H 'Content-Type: application/json' \
    -H "Authorization: Bearer $1" \
    -d "{\"brand\":\"$2\",\"model\":\"$3\",\"year\":2022,\"mileage\":15000,\"price\":$4,\"city\":\"Blumenau\"}" | jget id
}

vehicle_status() { curl -s "$VEHICLES_URL/api/vehicles/$1" | jget status; }

create_proposal() { # create_proposal TOKEN VEHICLE_ID VALOR -> imprime operationId
  local resp code
  resp=$(curl -s -w '\n%{http_code}' -X POST "$NEGOTIATIONS_URL/proposals" -H 'Content-Type: application/json' \
    -H "Authorization: Bearer $1" -d "{\"vehicleId\":\"$2\",\"amount\":$3,\"message\":\"demo\"}")
  code=$(echo "$resp" | tail -1)
  echo "    HTTP $code (R3: esperado 202 Accepted) -> $(echo "$resp" | head -1)" >&2
  echo "$resp" | head -1 | jget operationId
}

wait_operation() { # wait_operation OP_ID [segundos] -> imprime JSON final
  local op="$1" max="${2:-30}" i=0 st body
  while :; do
    body=$(curl -s "$NEGOTIATIONS_URL/proposals/status/$op")
    st=$(echo "$body" | jget status)
    [ "$st" != "PROCESSING" ] && { echo "$body"; return 0; }
    i=$((i+1)); [ "$i" -ge "$max" ] && { echo "$body"; return 0; }
    printf "    ... status=%s (%ss)\n" "$st" "$i" >&2
    sleep 1
  done
}

# Publica direto no exchange via API HTTP do RabbitMQ: publish RK MESSAGE_ID 'JSON'
publish() {
  local rk="$1" mid="$2" body escaped
  escaped=$(printf '%s' "$3" | sed 's/\\/\\\\/g; s/"/\\"/g')
  body="{\"properties\":{\"message_id\":\"$mid\",\"delivery_mode\":2,\"content_type\":\"application/json\"},\"routing_key\":\"$rk\",\"payload\":\"$escaped\",\"payload_encoding\":\"string\"}"
  curl -sf -u "$RABBIT_AUTH" -H 'content-type:application/json' -X POST \
    "$RABBIT_API/exchanges/%2F/$EXCHANGE/publish" -d "$body" >/dev/null
}

envelope() { # envelope TYPE MESSAGE_ID CORRELATION_ID 'PAYLOAD_JSON'
  printf '{"messageId":"%s","correlationId":"%s","type":"%s","version":1,"occurredAt":"%s","payload":%s}' \
    "$2" "$3" "$1" "$(now_iso)" "$4"
}

mongo() { # mongo DATABASE 'script js'
  docker compose exec -T mongodb mongosh --quiet "$1" --eval "$2"
}

queue_messages() { # queue_messages FILA -> nº de mensagens prontas
  curl -s -u "$RABBIT_AUTH" "$RABBIT_API/queues/%2F/$1" | jnum messages
}
