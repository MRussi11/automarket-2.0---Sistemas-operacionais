"""MS03 — Notificações (Python / FastAPI). Roda com 2+ réplicas na MESMA fila (R4).

R1: o messageId é gravado em processed_messages NA MESMA TRANSAÇÃO que a notificação.
    Mensagem repetida (F3) ou reentregue após queda de réplica (F2) não duplica o efeito.
F4: erro => nack(requeue) ; a fila quorum conta as entregas e, após QUEUE_DELIVERY_LIMIT,
    manda a mensagem para automarket.dlq — as demais mensagens seguem normalmente.
"""
import asyncio
import json
import logging
import os
import socket
from datetime import datetime, timezone

import aio_pika
import jwt
from fastapi import Depends, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from motor.motor_asyncio import AsyncIOMotorClient
from pymongo.errors import DuplicateKeyError

from .cloud_config import load_app_secrets

INSTANCE = socket.gethostname()
logging.basicConfig(level=logging.INFO, format=f"%(asctime)s [MS03 {INSTANCE}] %(levelname)s %(message)s")
log = logging.getLogger("notifications")

MONGO_URI = os.environ["MONGO_URI"]
RABBITMQ_URL = os.environ["RABBITMQ_URL"]
QUEUE = os.environ["NOTIFICATIONS_QUEUE"]
SECRETS: dict = {}

client = AsyncIOMotorClient(MONGO_URI)
db = client.get_default_database()

app = FastAPI(title="Notifications Service (MS03)")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def build_notification(ev_type: str, p: dict):
    """Retorna (userId, texto) ou (None, None) se o evento não gera aviso."""
    title = p.get("vehicleTitle") or p.get("vehicleId")
    if ev_type == "NOVA_PROPOSTA":
        return p["sellerId"], f"Nova proposta de R$ {p['proposedPrice']} no veículo {title} (sinal já pago)."
    if ev_type == "PROPOSTA_ACEITA":
        return p["buyerId"], f"Parabéns! Sua proposta para {title} foi aceita."
    if ev_type == "PROPOSTA_RECUSADA":
        return p["buyerId"], f"Sua proposta para {title} foi recusada pelo vendedor."
    if ev_type == "RESERVA_EXPIRADA":
        return p.get("buyerId"), f"A reserva do veículo {title} expirou e ele voltou ao catálogo."
    if ev_type == "NEGOCIACAO_CANCELADA":
        extra = " O sinal foi estornado." if p.get("depositRefunded") else ""
        return p["buyerId"], f"Não foi possível concluir sua proposta para {title}: {p.get('reason')}.{extra}"
    return None, None


async def process_message(message: aio_pika.abc.AbstractIncomingMessage):
    attempt = (message.headers or {}).get("x-delivery-count", 0)
    try:
        body = json.loads(message.body.decode())
        msg_id, ev_type, payload = body["messageId"], body["type"], body["payload"]
        corr = body.get("correlationId")
        uid, text = build_notification(ev_type, payload)
    except Exception as e:
        log.error("Mensagem venenosa (entrega #%s) -> nack/requeue: %s", attempt + 1, e)
        await message.nack(requeue=True)
        return

    try:
        delay = int(os.getenv("PROCESSING_DELAY_MS", "0"))
        if delay:  # simula processamento demorado (demonstração F2/F8) — fora da transação
            log.info("Processando %s %s ...", ev_type, msg_id)
            await asyncio.sleep(delay / 1000)
        async with await client.start_session() as s:
            async with s.start_transaction():
                if await db.processed_messages.find_one({"_id": msg_id}, session=s):
                    log.info("R1: mensagem %s já processada — duplicata ignorada", msg_id)
                else:
                    if uid:
                        await db.notifications.insert_one({
                            "userId": uid, "title": text, "type": ev_type, "read": False,
                            "messageId": msg_id, "correlationId": corr,
                            "processedBy": INSTANCE, "createdAt": now(),
                        }, session=s)
                    await db.processed_messages.insert_one(
                        {"_id": msg_id, "type": ev_type, "processedBy": INSTANCE, "processedAt": now()},
                        session=s)
                    log.info("Processado %s %s (entrega #%s)", ev_type, msg_id, attempt + 1)
        await message.ack()
    except DuplicateKeyError:
        log.info("R1: %s processada em paralelo por outra réplica — ack", msg_id)
        await message.ack()
    except Exception as e:
        log.error("Erro processando %s (entrega #%s): %s -> requeue", msg_id, attempt + 1, e)
        await message.nack(requeue=True)


async def consume_rabbitmq():
    """R6: laço explícito de reconexão. O connect_robust reconectava, mas não voltava a
    consumir a fila quorum depois de um restart do broker (fila ficava com 0 consumidores).
    Aqui, quando a conexão ou o canal caem, tudo é recriado e o consumo é registrado de novo."""
    while True:
        connection = None
        try:
            connection = await aio_pika.connect(RABBITMQ_URL, timeout=10)
            lost = asyncio.Event()
            connection.close_callbacks.add(lambda *_: lost.set())
            channel = await connection.channel()
            channel.close_callbacks.add(lambda *_: lost.set())
            await channel.set_qos(prefetch_count=5)
            queue = await channel.get_queue(QUEUE, ensure=True)  # topologia criada pelo rabbitmq-init
            await queue.consume(process_message)
            log.info("Consumindo %s", QUEUE)
            await lost.wait()
            log.warning("Conexão com o RabbitMQ perdida — reconectando em 5s (R6)")
        except Exception as e:
            log.warning("RabbitMQ indisponível, nova tentativa em 5s (R6): %s", e)
        finally:
            if connection is not None and not connection.is_closed:
                try:
                    await connection.close()
                except Exception:
                    pass
        await asyncio.sleep(5)


@app.on_event("startup")
async def startup():
    SECRETS.update(await asyncio.to_thread(load_app_secrets))
    await db.notifications.create_index([("userId", 1), ("createdAt", -1)])
    asyncio.create_task(consume_rabbitmq())


async def current_user(request: Request):
    auth = request.headers.get("Authorization", "")
    if not auth.startswith("Bearer "):
        return None
    try:
        return jwt.decode(auth[7:], SECRETS["JWT_SECRET"], algorithms=["HS256", "HS384", "HS512"])
    except Exception:
        return None


@app.get("/notifications")
async def get_notifications(user=Depends(current_user)):
    if not user:
        return []
    cursor = db.notifications.find({"userId": user["sub"]}).sort("createdAt", -1).limit(50)
    return [{**doc, "_id": str(doc["_id"]), "id": str(doc["_id"])} async for doc in cursor]


@app.get("/health")
async def health():
    return {"status": "ok", "service": "notifications", "instance": INSTANCE}
