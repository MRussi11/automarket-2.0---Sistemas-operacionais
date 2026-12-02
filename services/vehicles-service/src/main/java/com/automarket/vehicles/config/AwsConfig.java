package com.automarket.vehicles.config;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.S3Configuration;
import software.amazon.awssdk.services.secretsmanager.SecretsManagerClient;

import java.net.URI;

/**
 * Clientes AWS (S3 e Secrets Manager). Endpoint, região e credenciais vêm do ambiente
 * (AWS_ENDPOINT_URL, AWS_REGION, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY): o mesmo código
 * roda no MiniStack (endpoint http://ministack:4566) e na AWS real (endpoint vazio).
 */
@Configuration
public class AwsConfig {

    private final String endpoint;
    private final Region region;

    public AwsConfig(@Value("${automarket.aws.endpoint:}") String endpoint,
                     @Value("${automarket.aws.region:us-east-1}") String region) {
        this.endpoint = endpoint;
        this.region = Region.of(region);
    }

    @Bean
    public S3Client s3Client() {
        var b = S3Client.builder()
                .region(region)
                .serviceConfiguration(S3Configuration.builder().pathStyleAccessEnabled(true).build());
        if (!endpoint.isBlank()) b.endpointOverride(URI.create(endpoint));
        return b.build();
    }

    @Bean
    public SecretsManagerClient secretsManagerClient() {
        var b = SecretsManagerClient.builder().region(region);
        if (!endpoint.isBlank()) b.endpointOverride(URI.create(endpoint));
        return b.build();
    }
}
