"""Gateway de pagamento do SINAL — dependência lenta/instável SIMULADA (R5).

Latência e taxa de falha configuráveis por variável de ambiente:
  PAYMENT_LATENCY_MIN_MS / PAYMENT_LATENCY_MAX_MS  -> latência aleatória
  PAYMENT_FAILURE_RATE                             -> 0.0 a 1.0 (1.0 = sempre falha => F1)
Os valores são lidos a cada chamada.
"""
import asyncio
import logging
import os
import random
import uuid

log = logging.getLogger("payment-gateway")


class PaymentDeclined(Exception):
    pass


def _latency_ms() -> int:
    lo = int(os.getenv("PAYMENT_LATENCY_MIN_MS", "0"))
    hi = int(os.getenv("PAYMENT_LATENCY_MAX_MS", "0"))
    return random.randint(lo, hi) if hi > lo else lo


async def charge_deposit(negotiation_id: str, amount: float) -> str:
    """Cobra o sinal. Retorna o id da transação ou lança PaymentDeclined."""
    latency = _latency_ms()
    log.info("[gateway] cobrando sinal R$ %.2f da negociação %s (latência simulada %sms)",
             amount, negotiation_id, latency)
    await asyncio.sleep(latency / 1000)
    if random.random() < float(os.getenv("PAYMENT_FAILURE_RATE", "0")):
        log.warning("[gateway] FALHA simulada na cobrança da negociação %s", negotiation_id)
        raise PaymentDeclined("Gateway de pagamento indisponível/recusou a cobrança")
    tx = f"pay-{uuid.uuid4().hex[:12]}"
    log.info("[gateway] sinal aprovado: %s", tx)
    return tx


async def refund(transaction_id: str) -> None:
    """Estorno (compensação) — idempotente no lado do gateway simulado."""
    await asyncio.sleep(0.05)
    log.warning("[gateway] ESTORNO executado para a transação %s", transaction_id)
