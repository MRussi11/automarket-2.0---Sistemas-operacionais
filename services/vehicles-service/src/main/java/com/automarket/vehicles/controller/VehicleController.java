package com.automarket.vehicles.controller;

import com.automarket.vehicles.dto.StatusUpdateRequest;
import com.automarket.vehicles.dto.VehicleRequest;
import com.automarket.vehicles.model.VehicleAd;
import com.automarket.vehicles.service.StorageService;
import com.automarket.vehicles.service.VehicleService;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/vehicles")
public class VehicleController {

    private final VehicleService vehicleService;
    private final StorageService storageService;

    public VehicleController(VehicleService vehicleService, StorageService storageService) {
        this.vehicleService = vehicleService;
        this.storageService = storageService;
    }

    @GetMapping
    public List<VehicleAd> list(
            @RequestParam(required = false) String brand,
            @RequestParam(required = false) String model,
            @RequestParam(required = false) Integer minYear,
            @RequestParam(required = false) Double maxPrice) {
        return vehicleService.listPublic(brand, model, minYear, maxPrice);
    }

    @GetMapping("/mine")
    public List<VehicleAd> listMine(Authentication auth) {
        Map<String, String> user = getPrincipal(auth);
        return vehicleService.listBySeller(user.get("id"));
    }

    @GetMapping("/{id}")
    public VehicleAd getOne(@PathVariable String id) {
        return vehicleService.getById(id);
    }

    @PostMapping(consumes = MediaType.APPLICATION_JSON_VALUE)
    public ResponseEntity<VehicleAd> createJson(@Valid @RequestBody VehicleRequest req, Authentication auth) {
        Map<String, String> user = getPrincipal(auth);
        VehicleAd created = vehicleService.create(req, user.get("id"), user.get("name"), req.getImages());
        return ResponseEntity.status(HttpStatus.CREATED).body(created);
    }

    @PostMapping(consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ResponseEntity<VehicleAd> createMultipart(
            @Valid @RequestPart("vehicle") VehicleRequest req,
            @RequestPart(value = "images", required = false) List<MultipartFile> images,
            Authentication auth) {
        Map<String, String> user = getPrincipal(auth);
        List<String> urls = new ArrayList<>();
        if (images != null) {
            for (MultipartFile img : images) {
                if (!img.isEmpty()) {
                    urls.add(storageService.uploadImage(img));
                }
            }
        }
        VehicleAd created = vehicleService.create(req, user.get("id"), user.get("name"), urls);
        return ResponseEntity.status(HttpStatus.CREATED).body(created);
    }

    @PutMapping("/{id}")
    public VehicleAd update(@PathVariable String id, @Valid @RequestBody VehicleRequest req, Authentication auth) {
        Map<String, String> user = getPrincipal(auth);
        return vehicleService.update(id, req, user.get("id"));
    }

    @PatchMapping("/{id}/status")
    public VehicleAd patchStatus(@PathVariable String id, @Valid @RequestBody StatusUpdateRequest req, Authentication auth) {
        Map<String, String> user = getPrincipal(auth);
        return vehicleService.updateStatus(id, req.getStatus(), user.get("id"));
    }

    @DeleteMapping("/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void delete(@PathVariable String id, Authentication auth) {
        Map<String, String> user = getPrincipal(auth);
        vehicleService.delete(id, user.get("id"));
    }

    @SuppressWarnings("unchecked")
    private Map<String, String> getPrincipal(Authentication auth) {
        return (Map<String, String>) auth.getPrincipal();
    }
}
