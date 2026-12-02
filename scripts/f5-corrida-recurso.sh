#!/usr/bin/env bash
# F5 — 100 requisições simultâneas para 10 unidades. Esperado: exatamente 10 sucessos e 90 recusas.
source "$(dirname "$0")/lib.sh"
RUN=$(uuid | cut -c1-8); OUT=$(mktemp)

title "F5 — Corrida pelo recurso escasso (R2)"
curl -sf -X POST "$RESERVATIONS_URL/seed" -H 'Content-Type: application/json' -d '{"count":10,"prefix":"F5-V"}' >/dev/null
info "10 veículos de teste (F5-V0..F5-V9) com 1 unidade cada"
info "Disparando 100 requisições em paralelo..."
seq 0 99 | xargs -P 100 -I{} sh -c '
  i={}; v=$((i % 10))
  curl -s -o /dev/null -w "%{http_code}\n" -X POST "'"$RESERVATIONS_URL"'/reservations" \
    -H "Content-Type: application/json" \
    -d "{\"vehicleId\":\"F5-V$v\",\"negotiationId\":\"f5-'"$RUN"'-$i\",\"buyerId\":\"buyer-$i\",\"ttlSeconds\":120}"
' > "$OUT"

S=$(grep -c '^201$' "$OUT" || true); R=$(grep -c '^409$' "$OUT" || true); O=$((100 - S - R))
title "Resultado"
info "201 Created (sucesso): $S | 409 Conflict (recusada): $R | outros: $O"
mongo automarket_reservations "
printjson(db.reservations.aggregate([{\$match:{negotiationId:/^f5-$RUN/}},{\$group:{_id:'\$vehicleId',reservas:{\$sum:1}}},{\$sort:{_id:1}}]).toArray());
print('estoque disponível total:', db.vehiclestocks.aggregate([{\$match:{vehicleId:/^F5-V/}},{\$group:{_id:null,s:{\$sum:'\$available'}}}]).toArray()[0].s);
"
[ "$S" = "10" ] && [ "$R" = "90" ] && ok "Exatamente 10 sucessos e 90 recusas — zero reserva dupla" || fail "resultado inesperado"
rm -f "$OUT"
