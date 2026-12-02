"""Leitura de segredos no AWS Secrets Manager (MiniStack local ou AWS real).

Endpoint, região, credenciais e o id do segredo vêm de variáveis de ambiente
(AWS_ENDPOINT_URL, AWS_REGION, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, APP_SECRET_ID),
então o mesmo código roda no MiniStack e na AWS.
"""
import json
import logging
import os
import time

import boto3

log = logging.getLogger("cloud-config")


def load_app_secrets(retries: int = 30, delay: float = 2.0) -> dict:
    # Variável de ambiente explícita tem prioridade (útil para rodar fora do Docker)
    if os.getenv("JWT_SECRET"):
        return {"JWT_SECRET": os.environ["JWT_SECRET"],
                "INTERNAL_SERVICE_SECRET": os.getenv("INTERNAL_SERVICE_SECRET", "")}

    secret_id = os.environ["APP_SECRET_ID"]
    client = boto3.client(
        "secretsmanager",
        endpoint_url=os.getenv("AWS_ENDPOINT_URL") or None,
        region_name=os.getenv("AWS_REGION", "us-east-1"),
    )
    last_err = None
    for attempt in range(1, retries + 1):
        try:
            value = client.get_secret_value(SecretId=secret_id)["SecretString"]
            log.info("Segredos carregados do Secrets Manager (%s)", secret_id)
            return json.loads(value)
        except Exception as e:  # MiniStack ainda subindo, rede etc.
            last_err = e
            log.warning("Secrets Manager indisponível (tentativa %s/%s): %s", attempt, retries, e)
            time.sleep(delay)
    raise RuntimeError(f"Não foi possível ler o segredo {secret_id}: {last_err}")
