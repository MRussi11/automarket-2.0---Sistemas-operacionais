#!/bin/sh
# =============================================================================
# Provisiona a topologia do RabbitMQ (exchange, filas quorum, DLX/DLQ, bindings)
# Executado AUTOMATICAMENTE pelo container "rabbitmq-init" no docker compose up.
# Pode ser re-executado à vontade (todas as operações são idempotentes).
# Script POSIX (roda no curlimages/curl, Git Bash, Linux e macOS).
# =============================================================================
set -e

RABBIT_API="${RABBITMQ_MGMT_URL:-http://rabbitmq:15672/api}"
USER="${RABBITMQ_USER:-guest}"
PASS="${RABBITMQ_PASS:-guest}"
EXCHANGE="${EVENTS_EXCHANGE:-automarket.events}"
DLX="${DLX_EXCHANGE:-automarket.dlx}"
DLQ="${DLQ_NAME:-automarket.dlq}"
DELIVERY_LIMIT="${QUEUE_DELIVERY_LIMIT:-5}"

Q_VEHICLES="${VEHICLES_QUEUE:-vehicles.events.queue}"
Q_NOTIFICATIONS="${NOTIFICATIONS_QUEUE:-notifications.events.queue}"
Q_RESERVATIONS="${RESERVATIONS_QUEUE:-reservations.events.queue}"
Q_NEGOTIATIONS="${NEGOTIATIONS_QUEUE:-negotiations.events.queue}"

api() { # api METHOD PATH JSON
  code=$(curl -s -o /tmp/rmq_out -w "%{http_code}" -u "$USER:$PASS" -X "$1" "$RABBIT_API$2" \
    -H "content-type:application/json" -d "$3")
  case "$code" in
    2*) : ;;
    *) echo "ERRO $code em $1 $2: $(cat /tmp/rmq_out)"; exit 1 ;;
  esac
}

echo "[rabbitmq-init] Aguardando API de gerenciamento em $RABBIT_API ..."
i=0
until curl -sf -u "$USER:$PASS" "$RABBIT_API/overview" >/dev/null 2>&1; do
  i=$((i+1)); [ $i -gt 60 ] && { echo "RabbitMQ não respondeu"; exit 1; }
  sleep 2
done

echo "[rabbitmq-init] Exchanges..."
api PUT "/exchanges/%2F/$EXCHANGE" '{"type":"topic","durable":true}'
api PUT "/exchanges/%2F/$DLX" '{"type":"direct","durable":true}'

echo "[rabbitmq-init] DLQ $DLQ ..."
api PUT "/queues/%2F/$DLQ" '{"durable":true}'
api POST "/bindings/%2F/e/$DLX/q/$DLQ" '{"routing_key":"dead-letter"}'

# Filas QUORUM: o próprio broker conta as reentregas (x-delivery-limit).
# Após N tentativas (nack com requeue) a mensagem vai para a DLX -> DLQ (F4).
QUEUE_ARGS="{\"durable\":true,\"arguments\":{\"x-queue-type\":\"quorum\",\"x-delivery-limit\":$DELIVERY_LIMIT,\"x-dead-letter-exchange\":\"$DLX\",\"x-dead-letter-routing-key\":\"dead-letter\"}}"
for Q in "$Q_VEHICLES" "$Q_NOTIFICATIONS" "$Q_RESERVATIONS" "$Q_NEGOTIATIONS"; do
  echo "[rabbitmq-init] Fila $Q"
  api PUT "/queues/%2F/$Q" "$QUEUE_ARGS"
done

bind() { # bind QUEUE ROUTING_KEY...
  q="$1"; shift
  for rk in "$@"; do
    api POST "/bindings/%2F/e/$EXCHANGE/q/$q" "{\"routing_key\":\"$rk\"}"
  done
}

# MS01 Veículos: reflete o status do anúncio
bind "$Q_VEHICLES" ANUNCIO_RESERVADO ANUNCIO_LIBERADO RESERVA_EXPIRADA PROPOSTA_ACEITA
# MS03 Notificações: avisa comprador/vendedor
bind "$Q_NOTIFICATIONS" NOVA_PROPOSTA PROPOSTA_ACEITA PROPOSTA_RECUSADA RESERVA_EXPIRADA NEGOCIACAO_CANCELADA
# MS04 Reservas: confirma / libera / compensa
bind "$Q_RESERVATIONS" PROPOSTA_ACEITA PROPOSTA_RECUSADA NEGOCIACAO_CANCELADA
# MS02 Negociações: marca na proposta que a reserva venceu (a saga decide o desfecho, F7)
bind "$Q_NEGOTIATIONS" RESERVA_EXPIRADA

echo "[rabbitmq-init] Topologia RabbitMQ configurada com sucesso."
