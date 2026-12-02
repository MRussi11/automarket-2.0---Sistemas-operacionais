package com.automarket.vehicles.messaging;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.rabbitmq.client.Channel;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.nio.charset.StandardCharsets;

/**
 * Consumidor da fila do MS01. ACK manual SÓ depois do commit da transação (R1).
 * Erro => nack com requeue; a fila quorum conta as entregas e, após o limite,
 * manda para a DLQ (F4). Spring AMQP reconecta sozinho quando o broker volta (R6).
 */
@Component
public class VehicleEventConsumer {

    private static final Logger log = LoggerFactory.getLogger(VehicleEventConsumer.class);

    private final VehicleEventProcessor processor;
    private final ObjectMapper objectMapper;

    public VehicleEventConsumer(VehicleEventProcessor processor, ObjectMapper objectMapper) {
        this.processor = processor;
        this.objectMapper = objectMapper;
    }

    @RabbitListener(queues = "${automarket.messaging.queue}")
    public void onEvent(Message raw, Channel channel) throws IOException {
        long tag = raw.getMessageProperties().getDeliveryTag();
        Object count = raw.getMessageProperties().getHeaders().get("x-delivery-count");
        try {
            JsonNode envelope = objectMapper.readTree(new String(raw.getBody(), StandardCharsets.UTF_8));
            if (envelope == null || !envelope.hasNonNull("messageId") || !envelope.hasNonNull("type")
                    || !envelope.has("payload")) {
                throw new IllegalArgumentException("Envelope inválido");
            }
            processor.process(envelope);         // transação Mongo: efeito + processed_messages
            channel.basicAck(tag, false);
        } catch (DuplicateKeyException dup) {
            log.info("R1: mensagem processada em paralelo — ack");
            channel.basicAck(tag, false);
        } catch (Exception e) {
            log.error("Falha ao processar mensagem (entrega anterior #{}): {} -> nack/requeue",
                    count == null ? 0 : count, e.getMessage());
            channel.basicNack(tag, false, true);
        }
    }
}
