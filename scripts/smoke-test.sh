#!/usr/bin/env bash
# Fluxo feliz ponta a ponta: cadastro -> anúncio -> proposta (202) -> saga -> aceite -> VENDIDO.
source "$(dirname "$0")/lib.sh"

title "Health checks"
for u in "$VEHICLES_URL/actuator/health" "$NEGOTIATIONS_URL/health" "$NOTIFICATIONS_URL/health" "$RESERVATIONS_URL/health"; do
  wait_http "$u" 180 && ok "$u"
done

title "Fluxo principal"
read -r SELLER_TK _ <<< "$(register_user vendedor)"
read -r BUYER_TK _ <<< "$(register_user comprador)"
VID=$(create_vehicle "$SELLER_TK" Toyota Corolla 130000); info "Veículo $VID: $(vehicle_status "$VID")"
OP=$(create_proposal "$BUYER_TK" "$VID" 125000)
FINAL=$(wait_operation "$OP" 30); echo "    $FINAL"
[ "$(echo "$FINAL" | jget status)" = "COMPLETED" ] && ok "Saga concluída (reserva + sinal)" || { fail "saga falhou"; exit 1; }
sleep 3
info "Veículo após reserva: $(vehicle_status "$VID")"
PID=$(curl -s -H "Authorization: Bearer $SELLER_TK" "$NEGOTIATIONS_URL/proposals" | jget id)
curl -sf -X POST -H "Authorization: Bearer $SELLER_TK" "$NEGOTIATIONS_URL/proposals/$PID/accept" >/dev/null && ok "Vendedor aceitou"
sleep 4
[ "$(vehicle_status "$VID")" = "VENDIDO" ] && ok "Veículo VENDIDO (PROPOSTA_ACEITA consumido por MS01, MS03 e MS04)" || fail "status $(vehicle_status "$VID")"
info "Reserva: $(curl -s "$RESERVATIONS_URL/reservations?vehicleId=$VID" | jget status)"
info "Notificações do comprador:"; curl -s -H "Authorization: Bearer $BUYER_TK" "$NOTIFICATIONS_URL/notifications" | grep -o '"title":"[^"]*"'
