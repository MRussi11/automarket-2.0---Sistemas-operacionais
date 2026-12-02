#!/bin/sh
# =============================================================================
# Provisiona os serviços de nuvem (API AWS) no MiniStack — ou na AWS real.
# Executado AUTOMATICAMENTE pelo container "aws-init" (imagem amazon/aws-cli).
#   - S3 ............... bucket de imagens dos anúncios (MS01)
#   - Secrets Manager .. segredo com JWT_SECRET (lido no startup por MS01, MS02 e MS03)
#                        e INTERNAL_SERVICE_SECRET (semeado, reservado; nenhum serviço usa hoje)
# Idempotente: pode ser executado várias vezes.
# Para AWS real: deixe AWS_ENDPOINT_URL vazio e use credenciais reais.
# =============================================================================
set -e

REGION="${AWS_REGION:-us-east-1}"
BUCKET="${S3_BUCKET:-automarket-vehicles}"
SECRET_ID="${APP_SECRET_ID:-automarket/app-secrets}"
JWT="${SEED_JWT_SECRET:?defina SEED_JWT_SECRET no .env}"
INTERNAL="${SEED_INTERNAL_SECRET:?defina SEED_INTERNAL_SECRET no .env}"

EP=""
[ -n "$AWS_ENDPOINT_URL" ] && EP="--endpoint-url $AWS_ENDPOINT_URL"

echo "[aws-init] Endpoint: ${AWS_ENDPOINT_URL:-AWS real} | região: $REGION"
i=0
until aws $EP --region "$REGION" s3api list-buckets >/dev/null 2>&1; do
  i=$((i+1)); [ $i -gt 60 ] && { echo "[aws-init] endpoint não respondeu"; exit 1; }
  echo "[aws-init] aguardando endpoint AWS..."; sleep 2
done

# --- S3 ---------------------------------------------------------------------
if aws $EP --region "$REGION" s3api head-bucket --bucket "$BUCKET" >/dev/null 2>&1; then
  echo "[aws-init] Bucket s3://$BUCKET já existe"
else
  aws $EP --region "$REGION" s3api create-bucket --bucket "$BUCKET" >/dev/null
  echo "[aws-init] Bucket s3://$BUCKET criado"
fi
# leitura pública das imagens (o front exibe a URL direta do objeto)
aws $EP --region "$REGION" s3api put-bucket-policy --bucket "$BUCKET" --policy \
  "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Principal\":\"*\",\"Action\":\"s3:GetObject\",\"Resource\":\"arn:aws:s3:::$BUCKET/*\"}]}" \
  >/dev/null 2>&1 || echo "[aws-init] (aviso) política pública não aplicada"

# --- Secrets Manager --------------------------------------------------------
SECRET_JSON="{\"JWT_SECRET\":\"$JWT\",\"INTERNAL_SERVICE_SECRET\":\"$INTERNAL\"}"
if aws $EP --region "$REGION" secretsmanager describe-secret --secret-id "$SECRET_ID" >/dev/null 2>&1; then
  aws $EP --region "$REGION" secretsmanager put-secret-value --secret-id "$SECRET_ID" \
    --secret-string "$SECRET_JSON" >/dev/null
  echo "[aws-init] Segredo $SECRET_ID atualizado"
else
  aws $EP --region "$REGION" secretsmanager create-secret --name "$SECRET_ID" \
    --secret-string "$SECRET_JSON" >/dev/null
  echo "[aws-init] Segredo $SECRET_ID criado"
fi

echo "[aws-init] Infraestrutura de nuvem pronta."
