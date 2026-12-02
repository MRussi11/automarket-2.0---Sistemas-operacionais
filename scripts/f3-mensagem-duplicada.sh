#!/usr/bin/env bash
# F3 — Mesma mensagem (mesmo messageId) publicada 5 vezes. Esperado: UM único efeito.
source "$(dirname "$0")/lib.sh"
MID=$(uuid); SELLER="seller-f3-$(uuid | cut -c1-8)"

title "F3 — Publicando a MESMA mensagem 5x (messageId=$MID)"
MSG=$(envelope NOVA_PROPOSTA "$MID" "f3-$(uuid)" \
  "{\"negotiationId\":\"neg-f3\",\"vehicleId\":\"v-f3\",\"vehicleTitle\":\"Carro F3\",\"buyerId\":\"b-f3\",\"sellerId\":\"$SELLER\",\"proposedPrice\":90000}")
for i in 1 2 3 4 5; do publish NOVA_PROPOSTA "$MID" "$MSG"; info "publicação $i/5"; done
sleep 4

title "Verificação (automarket_notifications)"
N=$(mongo automarket_notifications "db.notifications.countDocuments({messageId:'$MID'})" | tr -d '\r')
P=$(mongo automarket_notifications "db.processed_messages.countDocuments({_id:'$MID'})" | tr -d '\r')
info "notificações com esse messageId: $N | registros em processed_messages: $P"
[ "$N" = "1" ] && ok "Um único efeito (R1 — idempotência)" || fail "esperado 1, obtido $N"
docker compose logs --since 1m notifications-service 2>/dev/null | grep "$MID" | tail -6
