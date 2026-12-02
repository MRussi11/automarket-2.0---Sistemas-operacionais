#!/usr/bin/env bash
# F2 — Serviço morre no meio: docker kill numa réplica do MS03 durante o processamento.
# Esperado: mensagens em andamento são reentregues (outra réplica/reinício) e o efeito ocorre UMA vez.
source "$(dirname "$0")/lib.sh"
N=${N:-20}
CORR="f2-$(uuid)"

title "F2 — docker kill em réplica do notifications-service"
info "Subindo 2 réplicas com processamento lento (PROCESSING_DELAY_MS=700)"
PROCESSING_DELAY_MS=700 docker compose up -d --no-deps --scale notifications-service=2 notifications-service >/dev/null 2>&1
sleep 8

info "Publicando $N eventos NOVA_PROPOSTA (correlationId=$CORR)"
for i in $(seq 1 "$N"); do
  MID=$(uuid)
  publish NOVA_PROPOSTA "$MID" "$(envelope NOVA_PROPOSTA "$MID" "$CORR" \
    "{\"negotiationId\":\"neg-f2-$i\",\"vehicleId\":\"v-f2\",\"vehicleTitle\":\"Carro F2 #$i\",\"buyerId\":\"b-f2\",\"sellerId\":\"seller-f2\",\"proposedPrice\":$((50000+i))}")"
done

sleep 3
VICTIM=$(docker compose ps -q notifications-service | head -1)
info "Matando a réplica $(docker inspect -f '{{.Name}}' "$VICTIM") NO MEIO do processamento (docker kill)"
docker kill "$VICTIM" >/dev/null
info "Mensagens não confirmadas (unacked) voltam para a fila e vão para a outra réplica..."

for _ in $(seq 1 40); do
  C=$(mongo automarket_notifications "db.notifications.countDocuments({correlationId:'$CORR'})" | tr -d '\r')
  printf "    notificações gravadas: %s/%s\n" "$C" "$N"
  [ "$C" -ge "$N" ] && break
  sleep 2
done

info "Reiniciando a réplica morta"
PROCESSING_DELAY_MS=700 docker compose up -d --no-deps --scale notifications-service=2 notifications-service >/dev/null 2>&1
sleep 6

title "Verificação no banco (automarket_notifications)"
mongo automarket_notifications "
const total = db.notifications.countDocuments({correlationId:'$CORR'});
const distintos = db.notifications.distinct('messageId', {correlationId:'$CORR'}).length;
print('notificações =', total, '| messageIds distintos =', distintos, '| esperado =', $N);
printjson(db.notifications.aggregate([{\$match:{correlationId:'$CORR'}},{\$group:{_id:'\$processedBy',qtd:{\$sum:1}}}]).toArray());
"
TOTAL=$(mongo automarket_notifications "db.notifications.countDocuments({correlationId:'$CORR'})" | tr -d '\r')
[ "$TOTAL" = "$N" ] && ok "Efeito aplicado exatamente uma vez por mensagem" || fail "esperado $N, obtido $TOTAL"
docker compose logs --since 3m notifications-service 2>/dev/null | grep -E "entrega #2|duplicata" | tail -5 || true

docker compose up -d --no-deps --scale notifications-service=2 notifications-service >/dev/null 2>&1; ok "notifications-service restaurado (2 réplicas, sem atraso)"
