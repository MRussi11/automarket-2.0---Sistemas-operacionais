package com.automarket.vehicles.service;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.web.multipart.MultipartFile;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.PutObjectRequest;

import java.util.UUID;

/** Upload das fotos dos anúncios no Amazon S3 (MiniStack local ou AWS real). */
@Service
public class StorageService {

    private final S3Client s3;
    private final String bucket;
    private final String publicUrl;

    public StorageService(S3Client s3,
                          @Value("${automarket.storage.bucket}") String bucket,
                          @Value("${automarket.storage.public-url:}") String publicUrl,
                          @Value("${automarket.aws.region:us-east-1}") String region) {
        this.s3 = s3;
        this.bucket = bucket;
        this.publicUrl = publicUrl.isBlank()
                ? "https://" + bucket + ".s3." + region + ".amazonaws.com"
                : publicUrl.replaceAll("/$", "") + "/" + bucket;
    }

    public String uploadImage(MultipartFile file) {
        try {
            String name = file.getOriginalFilename() == null ? "img" : file.getOriginalFilename().replaceAll("[^A-Za-z0-9._-]", "_");
            String key = "vehicles/" + UUID.randomUUID() + "-" + name;
            s3.putObject(PutObjectRequest.builder()
                            .bucket(bucket).key(key).contentType(file.getContentType()).build(),
                    RequestBody.fromInputStream(file.getInputStream(), file.getSize()));
            return publicUrl + "/" + key;
        } catch (Exception e) {
            throw new RuntimeException("Erro ao enviar imagem para o S3", e);
        }
    }
}
