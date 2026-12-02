package com.automarket.vehicles.repository;
import com.automarket.vehicles.model.VehicleAd;
import com.automarket.vehicles.model.AdStatus;
import org.springframework.data.mongodb.repository.MongoRepository;
import java.util.List;
public interface VehicleAdRepository extends MongoRepository<VehicleAd, String> {
    List<VehicleAd> findByStatusOrderByCreatedAtDesc(AdStatus status);
    List<VehicleAd> findBySellerIdOrderByCreatedAtDesc(String sellerId);
}