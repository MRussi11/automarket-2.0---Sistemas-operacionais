package com.automarket.vehicles.service;

import com.automarket.vehicles.dto.VehicleRequest;
import com.automarket.vehicles.model.AdStatus;
import com.automarket.vehicles.model.VehicleAd;
import com.automarket.vehicles.repository.VehicleAdRepository;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

import java.time.Instant;
import java.util.List;

@Service
public class VehicleService {

    private final VehicleAdRepository repository;

    public VehicleService(VehicleAdRepository repository) {
        this.repository = repository;
    }

    public List<VehicleAd> listPublic(String brand, String model, Integer minYear, Double maxPrice) {
        return repository.findByStatusOrderByCreatedAtDesc(AdStatus.ATIVO).stream()
                .filter(v -> brand == null || brand.isBlank() || v.getBrand().toLowerCase().contains(brand.toLowerCase()))
                .filter(v -> model == null || model.isBlank() || v.getModel().toLowerCase().contains(model.toLowerCase()))
                .filter(v -> minYear == null || v.getYear() >= minYear)
                .filter(v -> maxPrice == null || v.getPrice() <= maxPrice)
                .toList();
    }

    public List<VehicleAd> listBySeller(String sellerId) {
        return repository.findBySellerIdOrderByCreatedAtDesc(sellerId);
    }

    public VehicleAd getById(String id) {
        return repository.findById(id)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Anúncio não encontrado"));
    }

    public VehicleAd create(VehicleRequest req, String sellerId, String sellerName, List<String> uploadedUrls) {
        VehicleAd ad = new VehicleAd();
        ad.setBrand(req.getBrand());
        ad.setModel(req.getModel());
        ad.setYear(req.getYear());
        ad.setMileage(req.getMileage());
        ad.setPrice(req.getPrice());
        ad.setColor(req.getColor());
        ad.setFuel(req.getFuel());
        ad.setTransmission(req.getTransmission());
        ad.setCity(req.getCity());
        ad.setDescription(req.getDescription());
        ad.setImages(uploadedUrls != null && !uploadedUrls.isEmpty() ? uploadedUrls : req.getImages());
        ad.setStatus(AdStatus.ATIVO);
        ad.setSellerId(sellerId);
        ad.setSellerName(sellerName);
        ad.setCreatedAt(Instant.now());
        ad.setUpdatedAt(Instant.now());
        return repository.save(ad);
    }

    public VehicleAd update(String id, VehicleRequest req, String sellerId) {
        VehicleAd ad = getById(id);
        if (!ad.getSellerId().equals(sellerId)) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Sem permissão para editar este anúncio");
        }
        ad.setBrand(req.getBrand());
        ad.setModel(req.getModel());
        ad.setYear(req.getYear());
        ad.setMileage(req.getMileage());
        ad.setPrice(req.getPrice());
        ad.setColor(req.getColor());
        ad.setFuel(req.getFuel());
        ad.setTransmission(req.getTransmission());
        ad.setCity(req.getCity());
        ad.setDescription(req.getDescription());
        if (req.getImages() != null && !req.getImages().isEmpty()) {
            ad.setImages(req.getImages());
        }
        ad.setUpdatedAt(Instant.now());
        return repository.save(ad);
    }

    public VehicleAd updateStatus(String id, AdStatus newStatus, String requesterIdOrNull) {
        VehicleAd ad = getById(id);
        if (requesterIdOrNull != null && !ad.getSellerId().equals(requesterIdOrNull)) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Sem permissão para alterar status");
        }
        if (ad.getStatus() == AdStatus.VENDIDO && newStatus != AdStatus.VENDIDO) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Anúncio vendido não pode ser reaberto");
        }
        ad.setStatus(newStatus);
        ad.setUpdatedAt(Instant.now());
        return repository.save(ad);
    }

    public void delete(String id, String sellerId) {
        VehicleAd ad = getById(id);
        if (!ad.getSellerId().equals(sellerId)) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Sem permissão para excluir");
        }
        repository.delete(ad);
    }
}
