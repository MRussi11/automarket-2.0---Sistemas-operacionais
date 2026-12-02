package com.automarket.vehicles.config;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import software.amazon.awssdk.services.secretsmanager.SecretsManagerClient;

/** Segredos da aplicação lidos do AWS Secrets Manager na inicialização (com retry). */
@Component
public class AppSecrets {

    private static final Logger log = LoggerFactory.getLogger(AppSecrets.class);
    private final String jwtSecret;

    public AppSecrets(SecretsManagerClient client, ObjectMapper mapper,
                      @Value("${automarket.aws.secret-id}") String secretId,
                      @Value("${JWT_SECRET:}") String envOverride) throws Exception {
        this.jwtSecret = envOverride.isBlank() ? fetch(client, mapper, secretId) : envOverride;
    }

    private static String fetch(SecretsManagerClient client, ObjectMapper mapper, String secretId) throws Exception {
        Exception last = null;
        for (int attempt = 1; attempt <= 30; attempt++) {
            try {
                String raw = client.getSecretValue(r -> r.secretId(secretId)).secretString();
                JsonNode json = mapper.readTree(raw);
                log.info("Segredos carregados do Secrets Manager ({})", secretId);
                return json.get("JWT_SECRET").asText();
            } catch (Exception e) {
                last = e;
                log.warn("Secrets Manager indisponível (tentativa {}/30): {}", attempt, e.getMessage());
                Thread.sleep(2000);
            }
        }
        throw new IllegalStateException("Não foi possível ler o segredo " + secretId, last);
    }

    public String jwtSecret() { return jwtSecret; }
}
