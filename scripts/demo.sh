#!/usr/bin/env bash
# Uso: ./scripts/demo.sh F1|F2|F3|F4|F5|F6|F7|F8|smoke
cd "$(dirname "$0")"
case "$(echo "${1:-}" | tr "[:lower:]" "[:upper:]")" in
  F1) exec ./f1-compensacao.sh ;;
  F2) exec ./f2-servico-morre.sh ;;
  F3) exec ./f3-mensagem-duplicada.sh ;;
  F4) exec ./f4-mensagem-venenosa.sh ;;
  F5) exec ./f5-corrida-recurso.sh ;;
  F6) exec ./f6-broker-fora.sh ;;
  F7) exec ./f7-resposta-tardia.sh ;;
  F8) exec ./f8-escala-horizontal.sh ;;
  SMOKE) exec ./smoke-test.sh ;;
  *) echo "Uso: $0 F1|F2|F3|F4|F5|F6|F7|F8|smoke"; exit 1 ;;
esac
