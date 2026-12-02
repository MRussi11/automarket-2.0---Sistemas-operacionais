package com.automarket.vehicles.messaging;

import com.automarket.vehicles.model.AdStatus;
import com.automarket.vehicles.model.ProcessedMessage;
import com.automarket.vehicles.model.VehicleAd;
import com.automarket.vehicles.repository.ProcessedMessageRepository;
import com.automarket.vehicles.repository.VehicleAdRepository;
import com.fasterxml.jackson.databind.JsonNode;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;

@Service
public class VehicleEventProcessor {

    private static final Logger log = LoggerFactory.getLogger(VehicleEventProcessor.class);

    private final ProcessedMessageRepository processed;
    private final VehicleAdRepository vehicles;

    public VehicleEventProcessor(ProcessedMessageRepository processed, VehicleAdRepository vehicles) {
        this.processed = processed;
        this.vehicles = vehicles;
    }

    /** R1: efeito + registro do messageId na MESMA transação. */
    @Transactional
    public void process(JsonNode envelope) {
        String messageId = envelope.get("messageId").asText();
        String type = envelope.get("type").asText();
        if (processed.existsById(messageId)) {
            log.info("R1: mensagem {} já processada. Ignorando duplicata.", messageId);
            return;
        }
        String vehicleId = envelope.get("payload").path("vehicleId").asText("");
        AdStatus target = switch (type) {
            case "ANUNCIO_RESERVADO" -> AdStatus.RESERVADO;
            case "ANUNCIO_LIBERADO", "RESERVA_EXPIRADA" -> AdStatus.ATIVO;
            case "PROPOSTA_ACEITA" -> AdStatus.VENDIDO;
            default -> null;
        };
        if (target != null && !vehicleId.isBlank()) {
            vehicles.findById(vehicleId).ifPresentOrElse(ad -> apply(ad, target, type),
                    () -> log.warn("Evento {} para veículo inexistente {} — ignorado", type, vehicleId));
        }
        processed.insert(new ProcessedMessage(messageId, envelope.path("correlationId").asText(""), type));
    }

    private void apply(VehicleAd ad, AdStatus target, String type) {
        if (ad.getStatus() == AdStatus.VENDIDO) {
            log.info("Veículo {} já VENDIDO — evento {} não altera status", ad.getId(), type);
            return;
        }
        ad.setStatus(target);
        ad.setUpdatedAt(Instant.now());
        vehicles.save(ad);
        log.info("Veículo {} -> {} (evento {})", ad.getId(), target, type);
    }
}
