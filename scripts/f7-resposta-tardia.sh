#!/usr/bin/env bash
# F7 — Latência do gateway (15s) MAIOR que a expiração da reserva (6s).
# Esperado: reserva expira (veículo volta ao catálogo) e, quando o pagamento aprovado chega
#           atrasado, a saga ESTORNA o sinal e cancela a proposta.
source "$(dirname "$0")/lib.sh"

title "F7 — Resposta tardia (latência 15s > TTL 6s)"
restart_with negotiations-service PAYMENT_LATENCY_MIN_MS=15000 PAYMENT_LATENCY_MAX_MS=15000 RESERVATION_TTL_SECONDS=6
wait_http "$NEGOTIATIONS_URL/health"

read -r SELLER_TK _ <<< "$(register_user vendedor_f7)"
read -r BUYER_TK _ <<< "$(register_user comprador_f7)"
VID=$(create_vehicle "$SELLER_TK" Fiat Pulse 110000)
OP=$(create_proposal "$BUYER_TK" "$VID" 105000)
NEG=$(curl -s "$NEGOTIATIONS_URL/proposals/status/$OP" | jget negotiationId)
sleep 9
info "Após 9s (reserva expirada, gateway ainda processando):"
info "  reserva MS04: $(curl -s "$RESERVATIONS_URL/reservations?vehicleId=$VID" | jget status) | veículo MS01: $(vehicle_status "$VID")"
FINAL=$(wait_operation "$OP" 25); echo "    $FINAL"
sleep 3

title "Resultado"
mongo automarket_negotiations "printjson(db.payments.findOne({_id:'$NEG'}, {status:1, transactionId:1, amount:1}))"
PAY=$(mongo automarket_negotiations "print(db.payments.findOne({_id:'$NEG'}).status)" | tr -d '\r')
echo "$FINAL" | grep -q "tardia" && ok "Resultado atrasado detectado e compensado" || fail "saga não detectou atraso"
[ "$PAY" = "REFUNDED" ] && ok "Sinal estornado (payments.status=REFUNDED)" || fail "pagamento: $PAY"
[ "$(vehicle_status "$VID")" = "ATIVO" ] && ok "Veículo disponível no catálogo" || fail "veículo: $(vehicle_status "$VID")"
curl -s -H "Authorization: Bearer $BUYER_TK" "$NOTIFICATIONS_URL/notifications" | grep -o '"title":"[^"]*"' | head -3

title "Restaurando configuração normal"
restart_with negotiations-service
wait_http "$NEGOTIATIONS_URL/health" && ok "negotiations-service restaurado"
