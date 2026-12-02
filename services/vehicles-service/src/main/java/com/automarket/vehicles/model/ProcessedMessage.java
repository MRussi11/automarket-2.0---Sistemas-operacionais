package com.automarket.vehicles.model;

import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.mapping.Document;

import java.time.Instant;

@Document(collection = "processed_messages")
public class ProcessedMessage {
    @Id
    private String messageId;
    private String correlationId;
    private String eventType;
    private Instant processedAt;

    public ProcessedMessage() {}

    public ProcessedMessage(String messageId, String correlationId, String eventType) {
        this.messageId = messageId;
        this.correlationId = correlationId;
        this.eventType = eventType;
        this.processedAt = Instant.now();
    }

    public String getMessageId() { return messageId; }
    public void setMessageId(String messageId) { this.messageId = messageId; }
    public String getCorrelationId() { return correlationId; }
    public void setCorrelationId(String correlationId) { this.correlationId = correlationId; }
    public String getEventType() { return eventType; }
    public void setEventType(String eventType) { this.eventType = eventType; }
    public Instant getProcessedAt() { return processedAt; }
    public void setProcessedAt(Instant processedAt) { this.processedAt = processedAt; }
}
