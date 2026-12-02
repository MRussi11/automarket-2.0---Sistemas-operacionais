package com.automarket.vehicles.repository;

import com.automarket.vehicles.model.ProcessedMessage;
import org.springframework.data.mongodb.repository.MongoRepository;

public interface ProcessedMessageRepository extends MongoRepository<ProcessedMessage, String> {
}
