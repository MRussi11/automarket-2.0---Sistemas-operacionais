#!/usr/bin/env bash
# F4 — Payload inválido. Esperado: N tentativas (x-delivery-limit da fila quorum) e depois DLQ;
#      as mensagens válidas publicadas junto são processadas normalmente.
source "$(dirname "$0")/lib.sh"
CORR="f4-$(uuid)"
BEFORE=$(queue_messages "$DLQ"); BEFORE=${BEFORE:-0}

title "F4 — Mensagem venenosa"
info "DLQ ($DLQ) antes: $BEFORE mensagem(ns)"
publish NOVA_PROPOSTA "poison-$(uuid)" '{isto nao e JSON valido'
info "Venenosa publicada (routing NOVA_PROPOSTA)"
for i in 1 2 3; do
  MID=$(uuid)
  publish NOVA_PROPOSTA "$MID" "$(envelope NOVA_PROPOSTA "$MID" "$CORR" \
    "{\"negotiationId\":\"neg-f4-$i\",\"vehicleId\":\"v-f4\",\"vehicleTitle\":\"Carro F4\",\"buyerId\":\"b\",\"sellerId\":\"s-f4\",\"proposedPrice\":1000}")"
done
info "3 mensagens válidas publicadas logo depois"
sleep 12  # API de gerenciamento atualiza contadores a cada ~5s

AFTER=$(queue_messages "$DLQ"); AFTER=${AFTER:-0}
VALID=$(mongo automarket_notifications "db.notifications.countDocuments({correlationId:'$CORR'})" | tr -d '\r')
title "Resultado"
info "DLQ depois: $AFTER mensagem(ns)"
info "Mensagens válidas processadas: $VALID/3"
[ "$AFTER" -gt "$BEFORE" ] && ok "Venenosa enviada à DLQ após as tentativas" || fail "DLQ não recebeu"
[ "$VALID" = "3" ] && ok "Demais mensagens seguiram normalmente" || fail "válidas: $VALID"
info "Tentativas registradas nos logs:"
docker compose logs --since 1m notifications-service 2>/dev/null | grep -i "venenosa" | tail -6
info "Conteúdo da DLQ (sem remover): http://localhost:15672/#/queues/%2F/$DLQ  -> Get messages"
