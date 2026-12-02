# AutoMarket 2.0 — Sistema Distribuído (FURB · Sistemas Distribuídos)

Marketplace de veículos em que a proposta do comprador dispara uma **Saga**: reserva do veículo
(recurso escasso) → cobrança do sinal num gateway instável → proposta entregue ao vendedor, com
**compensação** automática em qualquer falha.

* **4 microsserviços, 3 linguagens:** Java (MS01 Veículos), Python (MS02 Negociações, MS03 Notificações), TypeScript (MS04 Reservas)
* **Mensageria:** RabbitMQ (exchange topic, filas quorum, DLQ) · **Nuvem (API AWS via MiniStack):** S3 + Secrets Manager
* **Banco por serviço:** MongoDB (um database por serviço, transações para Outbox e idempotência)
* **Contratos:** `contracts/` (AsyncAPI + JSON Schema, envelope único `messageId, correlationId, type, version, occurredAt, payload`)

## Integrantes

Matheus Machado Russi · Gustavo Felipe de Andrade · Nathan Ferreira Cezar · João Vitor Sanguanini

## Subir

```bash
cp .env.example .env          # PowerShell: Copy-Item .env.example .env
docker compose up -d --build
./scripts/smoke-test.sh       # Git Bash no Windows
```


## Demonstração das falhas

```bash
./scripts/demo.sh F1   # ... até F8
```

## Estrutura

```
contracts/                 AsyncAPI + JSON Schemas
docs/                      arquitetura
frontend/                  React (Vite) + Dockerfile
infrastructure/            init-rabbitmq.sh, ministack/init-aws.sh, nginx (LB do MS03)
scripts/                   smoke-test.sh, demo.sh, f1..f8 (bash + curl)
services/vehicles-service        MS01 Java 17 / Spring Boot
services/negotiations-service    MS02 Python / FastAPI (Saga + Outbox + gateway simulado)
services/notifications-service   MS03 Python / FastAPI (2+ réplicas)
services/reservations-service    MS04 TypeScript / Express (R2 + Outbox + TTL)
```
