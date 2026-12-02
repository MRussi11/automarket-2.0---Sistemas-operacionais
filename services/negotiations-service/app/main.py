"""MS02 — Negociações (Python / FastAPI). Orquestrador da SAGA de proposta.

Fluxo principal (POST /proposals -> 202 Accepted + operationId, R3):
  1. Consulta o anúncio no MS01 (precisa estar ATIVO)
  2. Reserva o veículo no MS04 (recurso escasso, R2)       — chamada idempotente por negotiationId
  3. Cobra o SINAL no gateway de pagamento (instável, R5)
  4. Trava a reserva como paga no MS04 (falha se a reserva expirou => resposta tardia, F7)
  5. Publica NOVA_PROPOSTA (via Outbox)
Qualquer falha => COMPENSAÇÃO: estorno do sinal (se cobrado), proposta FAILED e
evento NEGOCIACAO_CANCELADA (MS04 libera a reserva, MS03 avisa o comprador) — F1/F7.

Eventos publicados SEMPRE via Outbox transacional (F6): o estado e o evento são
gravados na MESMA transação Mongo; um worker drena o outbox quando o broker está no ar.
"""
import asyncio
import json
import logging
import os
import socket
import uuid
from datetime import datetime, timezone
from typing import Optional

import aio_pika
import httpx
import jwt
from fastapi import BackgroundTasks, Depends, FastAPI, HTTPException, Request, status
from fastapi.middleware.cors import CORSMiddleware
from motor.motor_asyncio import AsyncIOMotorClient
from pydantic import BaseModel
from pymongo.errors import DuplicateKeyError

from . import payment_gateway
from .cloud_config import load_app_secrets

logging.basicConfig(level=logging.INFO, format="%(asctime)s [MS02] %(levelname)s %(message)s")
log = logging.getLogger("negotiations")

# ---------------------------------------------------------------- configuração (env)
MONGO_URI = os.environ["MONGO_URI"]
RABBITMQ_URL = os.environ["RABBITMQ_URL"]
EXCHANGE = os.environ["EVENTS_EXCHANGE"]
QUEUE = os.environ["NEGOTIATIONS_QUEUE"]
VEHICLES_URL = os.environ["VEHICLES_SERVICE_URL"]
RESERVATIONS_URL = os.environ["RESERVATIONS_SERVICE_URL"]
RES_TIMEOUT = int(os.getenv("RESERVATION_HTTP_TIMEOUT_MS", "5000")) / 1000
RES_RETRIES = int(os.getenv("RESERVATION_MAX_RETRIES", "3"))
DEPOSIT_RATE = float(os.getenv("DEPOSIT_RATE", "0.10"))
INSTANCE = socket.gethostname()

SECRETS: dict = {}

client = AsyncIOMotorClient(MONGO_URI)
db = client.get_default_database()

app = FastAPI(title="Negotiations Service (MS02)", description="Negociações e Saga — AutoMarket 2.0")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def ttl_seconds() -> int:
    return int(os.getenv("RESERVATION_TTL_SECONDS", "120"))


def payment_timeout() -> float:
    return int(os.getenv("PAYMENT_TIMEOUT_MS", "30000")) / 1000


def envelope(ev_type: str, correlation_id: str, payload: dict, version: int = 1) -> dict:
    """Envelope único exigido: messageId, correlationId, type, version, occurredAt, payload."""
    return {
        "messageId": str(uuid.uuid4()),
        "correlationId": correlation_id,
        "type": ev_type,
        "version": version,
        "occurredAt": now(),
        "payload": payload,
    }


async def enqueue(event: dict, session) -> None:
    """Grava o evento no outbox (na mesma transação do efeito de negócio)."""
    await db.outbox.insert_one(
        {"_id": event["messageId"], "status": "PENDING", "routingKey": event["type"],
         "event": event, "createdAt": now()},
        session=session,
    )


# ---------------------------------------------------------------- auth
class ProposalRequest(BaseModel):
    vehicleId: str
    amount: float
    message: Optional[str] = None


class ActionRequest(BaseModel):
    reason: Optional[str] = None


async def verify_token(request: Request):
    auth = request.headers.get("Authorization", "")
    if not auth.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Token ausente")
    try:
        # jjwt (MS01) escolhe HS256/384/512 conforme o tamanho da chave
        return jwt.decode(auth[7:], SECRETS["JWT_SECRET"], algorithms=["HS256", "HS384", "HS512"])
    except Exception:
        raise HTTPException(status_code=401, detail="Token inválido")


# ---------------------------------------------------------------- outbox worker (F6 / R6)
_publish_channel: Optional[aio_pika.abc.AbstractRobustChannel] = None


async def outbox_worker():
    global _publish_channel
    connection = None
    while True:
        try:
            if connection is None:
                connection = await aio_pika.connect_robust(RABBITMQ_URL, reconnect_interval=3)
                _publish_channel = await connection.channel(publisher_confirms=True)
                log.info("Outbox conectado ao RabbitMQ")
            exchange = await _publish_channel.get_exchange(EXCHANGE, ensure=True)
            drained = 0
            async for doc in db.outbox.find({"status": "PENDING"}).sort("createdAt", 1).limit(200):
                ev = doc["event"]
                await exchange.publish(
                    aio_pika.Message(
                        body=json.dumps(ev).encode(),
                        message_id=ev["messageId"],
                        correlation_id=ev["correlationId"],
                        type=ev["type"],
                        content_type="application/json",
                        delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
                    ),
                    routing_key=doc["routingKey"],
                )  # aguarda o publisher confirm do broker
                await db.outbox.update_one({"_id": doc["_id"]},
                                           {"$set": {"status": "PUBLISHED", "publishedAt": now()}})
                drained += 1
            if drained:
                log.info("Outbox drenado: %s evento(s) publicados", drained)
            await asyncio.sleep(1)
        except Exception as e:
            log.warning("Broker indisponível — eventos permanecem no outbox (R6/F6): %s", e)
            if connection is not None and connection.is_closed:
                connection = None
            await asyncio.sleep(3)


# ---------------------------------------------------------------- consumidor (R1)
async def handle_event(message: aio_pika.abc.AbstractIncomingMessage):
    try:
        body = json.loads(message.body.decode())
        msg_id, ev_type, payload = body["messageId"], body["type"], body["payload"]
    except Exception as e:
        log.error("Mensagem inválida (tentativa %s) -> nack: %s",
                  (message.headers or {}).get("x-delivery-count", 0), e)
        await message.nack(requeue=True)  # fila quorum conta as tentativas e manda à DLQ
        return
    try:
        async with await client.start_session() as s:
            async with s.start_transaction():
                if await db.processed_messages.find_one({"_id": msg_id}, session=s):
                    log.info("R1: mensagem %s já processada — ignorando duplicata", msg_id)
                else:
                    if ev_type == "RESERVA_EXPIRADA":
                        # A reserva venceu enquanto a saga aguardava o sinal. Só registramos o fato;
                        # o desfecho (estorno + FAILED) é decidido pela saga quando o gateway responder (F7).
                        neg_id = payload["negotiationId"]
                        await db.proposals.update_one(
                            {"_id": neg_id, "status": "PROCESSING"},
                            {"$set": {"reservationExpired": True, "updatedAt": now()}}, session=s)
                        log.info("Reserva da negociação %s expirou (aguardando desfecho da saga)", neg_id)
                    await db.processed_messages.insert_one(
                        {"_id": msg_id, "type": ev_type, "processedAt": now()}, session=s)
        await message.ack()
    except DuplicateKeyError:
        await message.ack()
    except Exception as e:
        log.error("Erro processando %s: %s -> requeue", msg_id, e)
        await message.nack(requeue=True)


async def consumer_worker():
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
            await channel.set_qos(prefetch_count=10)
            queue = await channel.get_queue(QUEUE, ensure=True)  # topologia criada pelo rabbitmq-init
            await queue.consume(handle_event)
            log.info("Consumindo %s", QUEUE)
            await lost.wait()
            log.warning("Conexão do consumidor com o RabbitMQ perdida — reconectando em 5s (R6)")
        except Exception as e:
            log.warning("Falha ao conectar consumidor (%s). Nova tentativa em 5s", e)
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
    await db.operations.create_index("negotiationId")
    await db.outbox.create_index([("status", 1), ("createdAt", 1)])
    asyncio.create_task(outbox_worker())
    asyncio.create_task(consumer_worker())
    asyncio.create_task(recover_interrupted_sagas())


async def recover_interrupted_sagas():
    """Se o MS02 morreu no meio de uma saga, a task em background se perdeu.
    No reinício, toda operação ainda PROCESSING é órfã: compensa (estorna o sinal
    se já foi cobrado e cancela a reserva via NEGOCIACAO_CANCELADA)."""
    await asyncio.sleep(2)
    async for op in db.operations.find({"status": "PROCESSING"}):
        prop = await db.proposals.find_one({"_id": op["negotiationId"]})
        if not prop:
            continue
        pay = await db.payments.find_one({"_id": prop["_id"], "status": "CHARGED"})
        log.warning("Recuperação: saga %s interrompida — compensando", prop["_id"])
        await compensate(op["_id"], prop["_id"], prop, "Saga interrompida (serviço reiniciado)",
                         pay["transactionId"] if pay else None)


# ---------------------------------------------------------------- SAGA
class SagaFailure(Exception):
    pass


async def reserve_vehicle(neg_id: str, vehicle: dict, buyer_id: str) -> str:
    """Passo 2 — chamada idempotente (mesmo negotiationId) com timeout e retries."""
    body = {"negotiationId": neg_id, "vehicleId": vehicle["id"], "buyerId": buyer_id,
            "sellerId": vehicle["sellerId"], "ttlSeconds": ttl_seconds()}
    last = None
    for attempt in range(1, RES_RETRIES + 1):
        try:
            async with httpx.AsyncClient(timeout=RES_TIMEOUT) as http:
                r = await http.post(f"{RESERVATIONS_URL}/reservations", json=body)
            if r.status_code == 409:
                raise SagaFailure("Veículo já reservado por outro comprador")
            r.raise_for_status()
            return r.json()["reservationId"]
        except SagaFailure:
            raise
        except Exception as e:
            last = e
            log.warning("Reserva falhou (tentativa %s/%s): %s", attempt, RES_RETRIES, e)
            await asyncio.sleep(0.5 * attempt)
    raise SagaFailure(f"Serviço de reservas indisponível: {last}")


async def lock_reservation(reservation_id: str) -> bool:
    """Passo 4 — PENDING_PAYMENT -> PAID (atômico no MS04). False = reserva já expirou."""
    async with httpx.AsyncClient(timeout=RES_TIMEOUT) as http:
        r = await http.post(f"{RESERVATIONS_URL}/reservations/{reservation_id}/pay")
    if r.status_code == 409:
        return False
    r.raise_for_status()
    return True


async def compensate(op_id: str, neg_id: str, proposal: dict, reason: str, payment_tx: Optional[str]):
    log.warning("SAGA %s: COMPENSANDO — %s", neg_id, reason)
    if payment_tx:
        await payment_gateway.refund(payment_tx)
        await db.payments.update_one({"_id": neg_id}, {"$set": {"status": "REFUNDED", "refundedAt": now()}})
    async with await client.start_session() as s:
        async with s.start_transaction():
            await db.proposals.update_one({"_id": neg_id},
                                          {"$set": {"status": "FAILED", "failureReason": reason, "updatedAt": now()}},
                                          session=s)
            await db.operations.update_one({"_id": op_id},
                                           {"$set": {"status": "FAILED", "error": reason, "finishedAt": now()}},
                                           session=s)
            # MS04 libera a reserva (ou registra tombstone se ela ainda não chegou); MS03 avisa o comprador
            await enqueue(envelope("NEGOCIACAO_CANCELADA", op_id, {
                "negotiationId": neg_id,
                "vehicleId": proposal["vehicleId"],
                "vehicleTitle": proposal.get("vehicleTitle", ""),
                "buyerId": proposal["buyerId"],
                "sellerId": proposal.get("sellerId", ""),
                "reason": reason,
                "depositRefunded": bool(payment_tx),
            }), s)


async def run_saga(op_id: str, neg_id: str, proposal: dict):
    payment_tx = None
    try:
        # 1. Anúncio
        async with httpx.AsyncClient(timeout=5) as http:
            v = await http.get(f"{VEHICLES_URL}/api/vehicles/{proposal['vehicleId']}")
        if v.status_code != 200:
            raise SagaFailure("Anúncio não encontrado")
        vehicle = v.json()
        if vehicle.get("status") != "ATIVO":
            raise SagaFailure(f"Anúncio indisponível (status {vehicle.get('status')})")
        if vehicle["sellerId"] == proposal["buyerId"]:
            raise SagaFailure("Você não pode fazer proposta no próprio anúncio")
        proposal.update(sellerId=vehicle["sellerId"], sellerName=vehicle.get("sellerName", ""),
                        vehicleTitle=f"{vehicle['brand']} {vehicle['model']}")
        await db.proposals.update_one({"_id": neg_id}, {"$set": {
            "sellerId": proposal["sellerId"], "vehicleTitle": proposal["vehicleTitle"]}})

        # 2. Reserva (recurso escasso)
        reservation_id = await reserve_vehicle(neg_id, vehicle, proposal["buyerId"])
        await db.proposals.update_one({"_id": neg_id}, {"$set": {"reservationId": reservation_id}})
        log.info("SAGA %s: veículo reservado (%s)", neg_id, reservation_id)

        # 3. Sinal no gateway instável
        deposit = round(proposal["amount"] * DEPOSIT_RATE, 2)
        try:
            payment_tx = await asyncio.wait_for(
                payment_gateway.charge_deposit(neg_id, deposit), timeout=payment_timeout())
        except asyncio.TimeoutError:
            raise SagaFailure("Timeout no gateway de pagamento")
        except payment_gateway.PaymentDeclined as e:
            raise SagaFailure(f"Pagamento do sinal falhou: {e}")
        await db.payments.update_one({"_id": neg_id}, {"$set": {
            "transactionId": payment_tx, "amount": deposit, "status": "CHARGED", "chargedAt": now()}},
            upsert=True)

        # 4. Trava a reserva — se ela expirou enquanto o gateway demorava => resposta tardia (F7)
        if not await lock_reservation(reservation_id):
            raise SagaFailure("Resposta tardia do gateway: a reserva já havia expirado. Sinal estornado")

        # 5. Sucesso — estado + evento na mesma transação (Outbox)
        async with await client.start_session() as s:
            async with s.start_transaction():
                await db.proposals.update_one({"_id": neg_id}, {"$set": {
                    "status": "PENDING", "depositTx": payment_tx, "updatedAt": now()}}, session=s)
                await db.operations.update_one({"_id": op_id}, {"$set": {
                    "status": "COMPLETED", "finishedAt": now()}}, session=s)
                await enqueue(envelope("NOVA_PROPOSTA", op_id, {
                    "negotiationId": neg_id,
                    "reservationId": reservation_id,
                    "vehicleId": proposal["vehicleId"],
                    "vehicleTitle": proposal["vehicleTitle"],
                    "buyerId": proposal["buyerId"],
                    "buyerName": proposal["buyerName"],
                    "sellerId": proposal["sellerId"],
                    "sellerName": proposal["sellerName"],
                    "proposedPrice": proposal["amount"],
                    "message": proposal.get("message"),
                }), s)
        log.info("SAGA %s: CONCLUÍDA", neg_id)
    except SagaFailure as e:
        await compensate(op_id, neg_id, proposal, str(e), payment_tx)
    except Exception as e:
        log.exception("SAGA %s: erro inesperado", neg_id)
        await compensate(op_id, neg_id, proposal, f"Erro inesperado: {e}", payment_tx)


# ---------------------------------------------------------------- API
@app.post("/proposals", status_code=status.HTTP_202_ACCEPTED)
async def create_proposal(req: ProposalRequest, background: BackgroundTasks, user=Depends(verify_token)):
    if req.amount <= 0:
        raise HTTPException(400, "Valor inválido")
    op_id, neg_id = str(uuid.uuid4()), str(uuid.uuid4())
    proposal = {
        "_id": neg_id, "vehicleId": req.vehicleId, "buyerId": user["sub"],
        "buyerName": user.get("name", ""), "amount": req.amount, "message": req.message,
        "status": "PROCESSING", "createdAt": now(), "operationId": op_id,
    }
    async with await client.start_session() as s:
        async with s.start_transaction():
            await db.proposals.insert_one(proposal, session=s)
            await db.operations.insert_one({"_id": op_id, "negotiationId": neg_id, "status": "PROCESSING",
                                            "createdAt": now(), "acceptedBy": INSTANCE}, session=s)
    background.add_task(run_saga, op_id, neg_id, dict(proposal))
    return {"operationId": op_id, "negotiationId": neg_id, "status": "PROCESSING",
            "statusUrl": f"/proposals/status/{op_id}"}


@app.get("/proposals/status/{op_id}")
async def get_operation_status(op_id: str):
    op = await db.operations.find_one({"_id": op_id})
    if not op:
        raise HTTPException(404, "Operação não encontrada")
    op["operationId"] = op.pop("_id")
    return op


@app.get("/proposals")
async def list_proposals(user=Depends(verify_token)):
    uid = user["sub"]
    cursor = db.proposals.find({"$or": [{"buyerId": uid}, {"sellerId": uid}]}).sort("createdAt", -1)
    return [{**doc, "id": doc["_id"]} async for doc in cursor]


async def _decide(prop_id: str, user: dict, new_status: str, ev_type: str, extra: dict):
    async with await client.start_session() as s:
        async with s.start_transaction():
            prop = await db.proposals.find_one_and_update(
                {"_id": prop_id, "sellerId": user["sub"], "status": "PENDING"},
                {"$set": {"status": new_status, "updatedAt": now()}}, session=s)
            if not prop:
                raise HTTPException(409, "Proposta inexistente, não é sua ou não está pendente")
            await enqueue(envelope(ev_type, prop.get("operationId", prop_id), {
                "negotiationId": prop_id,
                "reservationId": prop.get("reservationId"),
                "vehicleId": prop["vehicleId"],
                "vehicleTitle": prop.get("vehicleTitle", ""),
                "buyerId": prop["buyerId"],
                "sellerId": prop["sellerId"],
                **extra(prop),
            }), s)


@app.post("/proposals/{prop_id}/accept")
async def accept_proposal(prop_id: str, user=Depends(verify_token)):
    await _decide(prop_id, user, "ACCEPTED", "PROPOSTA_ACEITA", lambda p: {"finalPrice": p["amount"]})
    return {"message": "Proposta aceita."}


@app.post("/proposals/{prop_id}/reject")
async def reject_proposal(prop_id: str, req: ActionRequest, user=Depends(verify_token)):
    await _decide(prop_id, user, "REJECTED", "PROPOSTA_RECUSADA", lambda p: {"reason": req.reason})
    return {"message": "Proposta recusada."}


@app.get("/outbox/stats")
async def outbox_stats():
    pending = await db.outbox.count_documents({"status": "PENDING"})
    published = await db.outbox.count_documents({"status": "PUBLISHED"})
    return {"pending": pending, "published": published}


@app.get("/health")
async def health():
    return {"status": "ok", "service": "negotiations", "instance": INSTANCE}
