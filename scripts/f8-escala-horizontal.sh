#!/usr/bin/env bash
# F8 — 3 réplicas do consumidor na mesma fila. Esperado: carga dividida, nenhum efeito duplicado.
source "$(dirname "$0")/lib.sh"
N=${N:-30}; CORR="f8-$(uuid)"

title "F8 — Escalando notifications-service para 3 réplicas"
PROCESSING_DELAY_MS=300 docker compose up -d --no-deps --scale notifications-service=3 notifications-service >/dev/null 2>&1
sleep 10
docker compose ps notifications-service

info "Publicando $N eventos distintos..."
for i in $(seq 1 "$N"); do
  MID=$(uuid)
  publish NOVA_PROPOSTA "$MID" "$(envelope NOVA_PROPOSTA "$MID" "$CORR" \
    "{\"negotiationId\":\"neg-f8-$i\",\"vehicleId\":\"v-f8\",\"vehicleTitle\":\"Carro F8 #$i\",\"buyerId\":\"b\",\"sellerId\":\"s-f8\",\"proposedPrice\":$((40000+i))}")"
done
sleep 12

title "Distribuição da carga entre as réplicas"
mongo automarket_notifications "
printjson(db.notifications.aggregate([{\$match:{correlationId:'$CORR'}},{\$group:{_id:'\$processedBy',mensagens:{\$sum:1}}}]).toArray());
print('total =', db.notifications.countDocuments({correlationId:'$CORR'}), '| distintos =', db.notifications.distinct('messageId',{correlationId:'$CORR'}).length);
"
T=$(mongo automarket_notifications "db.notifications.countDocuments({correlationId:'$CORR'})" | tr -d '\r')
[ "$T" = "$N" ] && ok "$N mensagens, $N efeitos — sem duplicação" || fail "total $T"

info "Voltando para 2 réplicas sem atraso"
docker compose up -d --no-deps --scale notifications-service=2 notifications-service >/dev/null 2>&1
