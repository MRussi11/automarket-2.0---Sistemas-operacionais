#!/usr/bin/env bash
# F6 — Broker fora do ar por 30s. Esperado: serviços seguem atendendo, eventos ficam no OUTBOX,
#      reconectam sozinhos quando o RabbitMQ volta e o outbox é drenado sem perder mensagens.
source "$(dirname "$0")/lib.sh"
DOWN=${DOWN:-30}

title "F6 — Parando o RabbitMQ por ${DOWN}s"
read -r SELLER_TK SELLER_ID <<< "$(register_user vendedor_f6)"
read -r BUYER_TK _ <<< "$(register_user comprador_f6)"
VID=$(create_vehicle "$SELLER_TK" Honda Civic 120000)

docker compose stop rabbitmq >/dev/null 2>&1
info "RabbitMQ PARADO. Criando proposta mesmo assim..."
OP=$(create_proposal "$BUYER_TK" "$VID" 118000)
FINAL=$(wait_operation "$OP" 20); echo "    $FINAL"
info "Outbox MS02 (negociações): $(curl -s "$NEGOTIATIONS_URL/outbox/stats")"
info "Outbox MS04 (reservas):    $(curl -s "$RESERVATIONS_URL/outbox/stats")"
info "Veículo no MS01 ainda: $(vehicle_status "$VID") (evento ANUNCIO_RESERVADO aguardando no outbox)"

for s in $(seq "$DOWN" -5 1); do printf "    broker fora... %ss\n" "$s"; sleep 5; done
docker compose start rabbitmq >/dev/null 2>&1
info "RabbitMQ RELIGADO — sem reiniciar nenhum serviço"

for _ in $(seq 1 30); do
  P2=$(curl -s "$NEGOTIATIONS_URL/outbox/stats" | jnum pending); P4=$(curl -s "$RESERVATIONS_URL/outbox/stats" | jnum pending)
  printf "    pendentes no outbox: MS02=%s MS04=%s\n" "$P2" "$P4"
  [ "$P2" = "0" ] && [ "$P4" = "0" ] && break
  sleep 3
done
sleep 5
title "Resultado"
info "Veículo no MS01: $(vehicle_status "$VID")"
NOTIF=$(curl -s -H "Authorization: Bearer $SELLER_TK" "$NOTIFICATIONS_URL/notifications")
echo "$NOTIF" | grep -q NOVA_PROPOSTA && ok "Vendedor recebeu NOVA_PROPOSTA (nenhuma mensagem perdida)" || fail "notificação não chegou"
[ "$(vehicle_status "$VID")" = "RESERVADO" ] && ok "MS01 consumiu ANUNCIO_RESERVADO após reconectar" || fail "MS01 não atualizou"
info "Logs de reconexão:"
docker compose logs --since 3m 2>/dev/null | grep -iE "reconect|conectad|Consumindo|drenado|Outbox conectado" | tail -10
