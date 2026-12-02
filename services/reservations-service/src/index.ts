/**
 * MS04 — Reservas (TypeScript / Node.js). Dono do RECURSO ESCASSO (o veículo).
 *
 * R2  Controle de concorrência: o estoque (available = 1) é decrementado com um
 *     update CONDICIONAL atômico ({available: {$gt: 0}}) dentro de uma transação.
 *     Conflitos de escrita são re-tentados pelo driver; quem chega depois recebe 409.
 *     => zero venda/reserva dupla mesmo com 100 requisições simultâneas (F5).
 * R1  Consumidor idempotente: messageId gravado na mesma transação do efeito.
 * F6  Outbox: a reserva e o evento ANUNCIO_RESERVADO são gravados juntos; um worker
 *     publica quando o broker estiver disponível (com publisher confirms).
 * F7  Tombstone: se a compensação (NEGOCIACAO_CANCELADA) chegar ANTES da reserva
 *     (resposta atrasada), a reserva tardia é recusada.
 */
import express, { Request, Response } from 'express';
import mongoose, { ClientSession } from 'mongoose';
import amqp, { ChannelModel, Channel, ConfirmChannel, ConsumeMessage } from 'amqplib';
import { v4 as uuidv4 } from 'uuid';
import os from 'os';

const PORT = parseInt(process.env.PORT || '8084', 10);
const MONGO_URI = requireEnv('MONGO_URI');
const RABBITMQ_URL = requireEnv('RABBITMQ_URL');
const EXCHANGE = requireEnv('EVENTS_EXCHANGE');
const QUEUE = requireEnv('RESERVATIONS_QUEUE');
const INSTANCE = os.hostname();

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Variável de ambiente obrigatória ausente: ${name}`);
  return v;
}
const log = (...a: unknown[]) => console.log(new Date().toISOString(), '[MS04]', ...a);

// ------------------------------------------------------------------ modelos
const VehicleStock = mongoose.model('VehicleStock', new mongoose.Schema({
  vehicleId: { type: String, unique: true, required: true },
  available: { type: Number, default: 1, min: 0 },
}, { versionKey: 'version' }));

type ResStatus = 'PENDING_PAYMENT' | 'PAID' | 'CONFIRMED' | 'RELEASED' | 'EXPIRED';
const Reservation = mongoose.model('Reservation', new mongoose.Schema({
  reservationId: { type: String, unique: true, required: true },
  negotiationId: { type: String, unique: true, required: true }, // idempotência da chamada da saga
  vehicleId: { type: String, required: true, index: true },
  buyerId: String,
  sellerId: String,
  status: { type: String, enum: ['PENDING_PAYMENT', 'PAID', 'CONFIRMED', 'RELEASED', 'EXPIRED'], default: 'PENDING_PAYMENT' },
  expiresAt: { type: Date, required: true },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
}));

// negociações canceladas (compensação que chegou antes da reserva — F7)
const CancelledNegotiation = mongoose.model('CancelledNegotiation', new mongoose.Schema({
  _id: String, reason: String, at: { type: Date, default: Date.now },
}));

const ProcessedMessage = mongoose.model('ProcessedMessage', new mongoose.Schema({
  _id: String, type: String, processedAt: { type: Date, default: Date.now },
}));

const Outbox = mongoose.model('Outbox', new mongoose.Schema({
  _id: String,
  routingKey: String,
  event: Object,
  status: { type: String, default: 'PENDING', index: true },
  createdAt: { type: Date, default: Date.now },
  publishedAt: Date,
}), 'outbox');

class Conflict extends Error {}

async function enqueue(type: string, correlationId: string, payload: Record<string, unknown>, session: ClientSession) {
  const event = {
    messageId: uuidv4(), correlationId: correlationId || uuidv4(), type, version: 1,
    occurredAt: new Date().toISOString(), payload,
  };
  await Outbox.create([{ _id: event.messageId, routingKey: type, event }], { session });
}

async function releaseStock(resDoc: any, newStatus: ResStatus, session: ClientSession) {
  resDoc.status = newStatus;
  resDoc.updatedAt = new Date();
  await resDoc.save({ session });
  await VehicleStock.updateOne({ vehicleId: resDoc.vehicleId }, { $inc: { available: 1 } }, { session });
}

// ------------------------------------------------------------------ API
const app = express();
app.use(express.json());
app.use((_req, res, next) => { res.setHeader('Access-Control-Allow-Origin', '*'); next(); });

app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'reservations', instance: INSTANCE }));

/** Passo 2 da saga — idempotente por negotiationId. */
app.post('/reservations', async (req: Request, res: Response) => {
  const { vehicleId, negotiationId, buyerId, sellerId } = req.body || {};
  if (!vehicleId || !negotiationId) return res.status(400).json({ error: 'vehicleId e negotiationId são obrigatórios' });
  const ttl = parseInt(req.body.ttlSeconds || process.env.RESERVATION_TTL_SECONDS || '120', 10);

  try {
    const result = await mongoose.connection.transaction(async (session) => {
      const existing = await Reservation.findOne({ negotiationId }).session(session);
      if (existing) {
        if (['RELEASED', 'EXPIRED'].includes(existing.status)) throw new Conflict('Reserva desta negociação já foi encerrada');
        return { reservationId: existing.reservationId, status: existing.status, idempotent: true };
      }
      if (await CancelledNegotiation.exists({ _id: negotiationId }).session(session)) {
        throw new Conflict('Negociação já foi cancelada (compensação recebida antes da reserva)');
      }
      // R2: decremento condicional atômico
      const stock = await VehicleStock.findOneAndUpdate(
        { vehicleId, available: { $gt: 0 } },
        { $inc: { available: -1, version: 1 } },
        { new: true, session },
      );
      if (!stock) {
        if (await VehicleStock.exists({ vehicleId }).session(session)) throw new Conflict('Veículo já reservado (R2)');
        await VehicleStock.create([{ vehicleId, available: 0 }], { session }); // 1º acesso: cria já ocupado
      }
      const reservationId = uuidv4();
      const expiresAt = new Date(Date.now() + ttl * 1000);
      await Reservation.create([{ reservationId, negotiationId, vehicleId, buyerId, sellerId, expiresAt }], { session });
      await enqueue('ANUNCIO_RESERVADO', negotiationId, { reservationId, vehicleId, negotiationId, buyerId, expiresAt }, session);
      return { reservationId, status: 'PENDING_PAYMENT', expiresAt, idempotent: false };
    });
    log(`Reserva ${result.reservationId} para veículo ${vehicleId} (neg ${negotiationId})${result.idempotent ? ' [idempotente]' : ''}`);
    return res.status(result.idempotent ? 200 : 201).json(result);
  } catch (err: any) {
    if (err instanceof Conflict) return res.status(409).json({ error: err.message });
    if (err?.code === 11000) return res.status(409).json({ error: 'Conflito de concorrência (R2)' });
    log('Erro ao reservar:', err?.message);
    return res.status(500).json({ error: err?.message });
  }
});

/** Passo 4 da saga — só trava se a reserva ainda não expirou (F7). */
app.post('/reservations/:id/pay', async (req, res) => {
  const doc = await Reservation.findOneAndUpdate(
    { reservationId: req.params.id, status: 'PENDING_PAYMENT', expiresAt: { $gt: new Date() } },
    { $set: { status: 'PAID', updatedAt: new Date() } },
    { new: true },
  );
  if (doc) return res.json({ reservationId: doc.reservationId, status: doc.status });
  const cur = await Reservation.findOne({ reservationId: req.params.id });
  if (cur?.status === 'PAID') return res.json({ reservationId: cur.reservationId, status: 'PAID' }); // idempotente
  return res.status(409).json({ error: 'Reserva expirada ou encerrada', status: cur?.status || 'NOT_FOUND' });
});

app.get('/reservations/:id', async (req, res) => {
  const doc = await Reservation.findOne({ reservationId: req.params.id }).lean();
  return doc ? res.json(doc) : res.status(404).json({ error: 'não encontrada' });
});

app.get('/reservations', async (req, res) => {
  const filter: Record<string, unknown> = {};
  if (req.query.vehicleId) filter.vehicleId = String(req.query.vehicleId);
  res.json(await Reservation.find(filter).sort({ createdAt: -1 }).limit(200).lean());
});

/** Apoio à demo F5: cria N veículos de teste com 1 unidade cada. */
app.post('/seed', async (req, res) => {
  const count = parseInt(req.body?.count || '10', 10);
  const prefix = String(req.body?.prefix || 'F5-V');
  const ids = Array.from({ length: count }, (_, i) => `${prefix}${i}`);
  await VehicleStock.deleteMany({ vehicleId: { $in: ids } });
  await Reservation.deleteMany({ vehicleId: { $in: ids } });
  await VehicleStock.insertMany(ids.map((vehicleId) => ({ vehicleId, available: 1 })));
  res.json({ message: `Seeded ${count} veículos`, vehicleIds: ids });
});

app.get('/outbox/stats', async (_req, res) => {
  res.json({
    pending: await Outbox.countDocuments({ status: 'PENDING' }),
    published: await Outbox.countDocuments({ status: 'PUBLISHED' }),
  });
});

// ------------------------------------------------------------------ RabbitMQ
let connection: ChannelModel | null = null;
let pubChannel: ConfirmChannel | null = null;
let connecting = false;

async function handleMessage(ch: Channel, msg: ConsumeMessage | null) {
  if (!msg) return;
  const attempt = Number(msg.properties.headers?.['x-delivery-count'] || 0) + 1;
  let envelope: any;
  try {
    envelope = JSON.parse(msg.content.toString());
    if (!envelope.messageId || !envelope.type || !envelope.payload) throw new Error('envelope inválido');
  } catch (e: any) {
    log(`Mensagem venenosa (entrega #${attempt}) -> nack/requeue: ${e.message}`);
    return ch.nack(msg, false, true); // quorum: após o limite vai para a DLQ
  }
  const { messageId, correlationId, type, payload } = envelope;
  try {
    await mongoose.connection.transaction(async (session) => {
      if (await ProcessedMessage.exists({ _id: messageId }).session(session)) {
        log(`R1: mensagem ${messageId} já processada — ignorando`);
        return;
      }
      const active = await Reservation.findOne({
        negotiationId: payload.negotiationId, status: { $in: ['PENDING_PAYMENT', 'PAID'] },
      }).session(session);

      if (type === 'PROPOSTA_ACEITA' && active) {
        active.status = 'CONFIRMED';
        active.updatedAt = new Date();
        await active.save({ session });
        log(`Reserva ${active.reservationId} CONFIRMADA (venda)`);
      } else if (type === 'PROPOSTA_RECUSADA' || type === 'NEGOCIACAO_CANCELADA') {
        if (type === 'NEGOCIACAO_CANCELADA') {
          await CancelledNegotiation.updateOne({ _id: payload.negotiationId },
            { $setOnInsert: { reason: payload.reason } }, { upsert: true, session });
        }
        if (active) {
          await releaseStock(active, 'RELEASED', session);
          await enqueue('ANUNCIO_LIBERADO', correlationId, {
            reservationId: active.reservationId, vehicleId: active.vehicleId,
            negotiationId: active.negotiationId, reason: type,
          }, session);
          log(`COMPENSAÇÃO: reserva ${active.reservationId} liberada (${type})`);
        }
      }
      await ProcessedMessage.create([{ _id: messageId, type }], { session });
    });
    ch.ack(msg);
  } catch (err: any) {
    if (err?.code === 11000) return ch.ack(msg); // processada em paralelo
    log(`Erro processando ${messageId} (entrega #${attempt}): ${err.message} -> requeue`);
    ch.nack(msg, false, true);
  }
}

async function connectRabbit() {
  if (connecting) return;
  connecting = true;
  let conn: ChannelModel | null = null;
  try {
    conn = await amqp.connect(RABBITMQ_URL);
    conn.on('error', (e) => log('Erro na conexão RabbitMQ:', e.message));
    const consumeCh = await conn.createChannel();
    await consumeCh.prefetch(10);
    await consumeCh.checkQueue(QUEUE); // topologia criada pelo rabbitmq-init
    await consumeCh.consume(QUEUE, (m) => handleMessage(consumeCh, m), { noAck: false });
    pubChannel = await conn.createConfirmChannel();
    // só registra a reconexão depois que tudo subiu: evita dois ciclos de reconexão em paralelo
    conn.on('close', () => {
      log('Conexão RabbitMQ perdida — reconectando em 3s (R6)');
      connection = null; pubChannel = null;
      setTimeout(connectRabbit, 3000);
    });
    connection = conn;
    log(`Conectado ao RabbitMQ, consumindo ${QUEUE}`);
  } catch (err: any) {
    pubChannel = null;
    if (conn) await conn.close().catch(() => {}); // não deixa conexão meio configurada aberta
    log(`RabbitMQ indisponível (${err.message}) — nova tentativa em 5s`);
    setTimeout(connectRabbit, 5000);
  } finally {
    connecting = false;
  }
}

async function drainOutbox() {
  if (!pubChannel) return;
  const pending = await Outbox.find({ status: 'PENDING' }).sort({ createdAt: 1 }).limit(200);
  for (const doc of pending) {
    const ev: any = doc.event;
    pubChannel.publish(EXCHANGE, doc.routingKey as string, Buffer.from(JSON.stringify(ev)), {
      persistent: true, messageId: ev.messageId, correlationId: ev.correlationId,
      type: ev.type, contentType: 'application/json',
    });
    await pubChannel.waitForConfirms();
    await Outbox.updateOne({ _id: doc._id }, { $set: { status: 'PUBLISHED', publishedAt: new Date() } });
  }
  if (pending.length) log(`Outbox drenado: ${pending.length} evento(s)`);
}

async function expireReservations() {
  const due = await Reservation.find({ status: 'PENDING_PAYMENT', expiresAt: { $lte: new Date() } }).limit(100);
  for (const r of due) {
    await mongoose.connection.transaction(async (session) => {
      const doc = await Reservation.findOneAndUpdate(
        { _id: r._id, status: 'PENDING_PAYMENT' },
        { $set: { status: 'EXPIRED', updatedAt: new Date() } }, { new: true, session });
      if (!doc) return; // outra réplica já expirou
      await VehicleStock.updateOne({ vehicleId: doc.vehicleId }, { $inc: { available: 1 } }, { session });
      await enqueue('RESERVA_EXPIRADA', doc.negotiationId, {
        reservationId: doc.reservationId, vehicleId: doc.vehicleId, negotiationId: doc.negotiationId,
        buyerId: doc.buyerId, sellerId: doc.sellerId,
      }, session);
      log(`Reserva ${doc.reservationId} EXPIRADA -> RESERVA_EXPIRADA no outbox`);
    });
  }
}

function loop(fn: () => Promise<void>, ms: number, name: string) {
  const tick = async () => {
    try { await fn(); } catch (e: any) { log(`${name}: ${e.message}`); }
    setTimeout(tick, ms);
  };
  setTimeout(tick, ms);
}

async function start() {
  await mongoose.connect(MONGO_URI);
  await Promise.all([VehicleStock.init(), Reservation.init(), Outbox.init()]);
  connectRabbit();
  loop(drainOutbox, 1000, 'outbox');
  loop(expireReservations, 2000, 'ttl-worker');
  app.listen(PORT, () => log(`Reservations service na porta ${PORT} (${INSTANCE})`));
}

start().catch((e) => { console.error(e); process.exit(1); });
