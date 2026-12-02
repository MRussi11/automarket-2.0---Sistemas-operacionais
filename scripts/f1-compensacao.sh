#!/usr/bin/env bash
# F1 — Compensação: gateway de pagamento do sinal com 100% de falha.
# Esperado: reserva desfeita (RELEASED), veículo volta a ATIVO, proposta FAILED, comprador notificado.
source "$(dirname "$0")/lib.sh"

title "F1 — Compensação (PAYMENT_FAILURE_RATE=1.0)"
restart_with negotiations-service PAYMENT_FAILURE_RATE=1.0
wait_http "$NEGOTIATIONS_URL/health"

read -r SELLER_TK _ <<< "$(register_user vendedor_f1)"
read -r BUYER_TK BUYER_ID <<< "$(register_user comprador_f1)"
VID=$(create_vehicle "$SELLER_TK" VW "Golf GTI" 150000)
info "Veículo $VID criado (status $(vehicle_status "$VID"))"

OP=$(create_proposal "$BUYER_TK" "$VID" 145000)
info "Operação $OP — acompanhando a saga..."
FINAL=$(wait_operation "$OP" 30)
echo "    $FINAL"
sleep 7  # tempo p/ NEGOCIACAO_CANCELADA -> MS04 -> ANUNCIO_LIBERADO -> MS01

title "Estado após a compensação"
RES=$(curl -s "$RESERVATIONS_URL/reservations?vehicleId=$VID")
info "Reserva (MS04): $(echo "$RES" | jget status)"
info "Veículo (MS01): $(vehicle_status "$VID")"
NOTIF=$(curl -s -H "Authorization: Bearer $BUYER_TK" "$NOTIFICATIONS_URL/notifications")
info "Notificação do comprador (MS03): $(echo "$NOTIF" | jget title)"

[ "$(echo "$FINAL" | jget status)" = "FAILED" ] && ok "Saga FAILED com compensação" || fail "status inesperado"
[ "$(echo "$RES" | jget status)" = "RELEASED" ] && ok "Reserva liberada" || fail "reserva não liberada"
[ "$(vehicle_status "$VID")" = "ATIVO" ] && ok "Veículo de volta ao catálogo" || fail "veículo não voltou a ATIVO"
echo "$NOTIF" | grep -q NEGOCIACAO_CANCELADA && ok "Comprador notificado" || fail "sem notificação"

info "Logs relevantes:"
docker compose logs --since 2m negotiations-service reservations-service 2>/dev/null | grep -E "COMPENS|FALHA simulada|liberada" | tail -6

title "Restaurando configuração normal"
restart_with negotiations-service
wait_http "$NEGOTIATIONS_URL/health" && ok "negotiations-service restaurado"
