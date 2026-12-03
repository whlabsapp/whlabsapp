#!/usr/bin/env bash
# Applies database migrations, then releases an image to Cloud Run.
# Used by the GitHub "Deploy" workflow; can also be run by hand in Cloud Shell:
#
#   bash infra/deploy.sh                 # builds the current checkout, then deploys
#   bash infra/deploy.sh IMAGE_URL       # deploys an image that is already pushed
set -euo pipefail
cd "$(dirname "$0")"
source ./config.sh

say() { printf '\n== %s\n' "$*"; }
# GitHub's runner already has the project set; only set it for manual runs.
[[ -n "${CLOUDSDK_CORE_PROJECT:-}" ]] || gcloud config set project "$PROJECT_ID" >/dev/null

IMAGE="${1:-}"
if [[ -z "$IMAGE" ]]; then
  IMAGE="${IMAGE_BASE}:manual-$(date +%Y%m%d-%H%M%S)"
  say "Building ${IMAGE}"
  gcloud auth configure-docker "${REGION}-docker.pkg.dev" --quiet
  docker build -t "$IMAGE" ..
  docker push "$IMAGE"
fi

gcloud secrets describe "$SECRET_DB_PASSWORD" >/dev/null 2>&1 ||
  { echo "The database has not been created yet. Run: bash infra/create-database.sh"; exit 1; }

DB_ENV="DB_HOST=/cloudsql/${SQL_CONNECTION},DB_NAME=${DB_NAME},DB_USER=${DB_USER}"

say "Applying database migrations"
gcloud run jobs deploy "$SETUP_JOB" \
  --image "$IMAGE" --region "$REGION" \
  --service-account "$RUNTIME_SA_EMAIL" \
  --set-cloudsql-instances "$SQL_CONNECTION" \
  --set-env-vars "NODE_ENV=production,${DB_ENV}" \
  --set-secrets "DB_PASSWORD=${SECRET_DB_PASSWORD}:latest" \
  --command node --args scripts/migrate.js \
  --max-retries 0 --task-timeout 10m \
  --execute-now --wait

SECRETS="DB_PASSWORD=${SECRET_DB_PASSWORD}:latest,SESSION_SECRET=${SECRET_SESSION}:latest"
if gcloud secrets describe "$SECRET_GOOGLE_ID" >/dev/null 2>&1 &&
   gcloud secrets describe "$SECRET_GOOGLE_SECRET" >/dev/null 2>&1; then
  SECRETS="${SECRETS},GOOGLE_CLIENT_ID=${SECRET_GOOGLE_ID}:latest,GOOGLE_CLIENT_SECRET=${SECRET_GOOGLE_SECRET}:latest"
else
  echo "Note: Google sign-in is not configured yet (run infra/set-google-signin.sh); deploying without it."
fi
if gcloud secrets describe "$SECRET_CLAUDE_KEY" >/dev/null 2>&1; then
  SECRETS="${SECRETS},ANTHROPIC_API_KEY=${SECRET_CLAUDE_KEY}:latest"
else
  echo "Note: no Claude API key stored yet (run infra/set-claude-key.sh); document reading stays off."
fi

say "Releasing the app"
# --no-invoker-iam-check makes the service reachable from the internet; the app
# does its own sign-in. (Works under an org policy that forbids "allUsers".)
gcloud run deploy "$SERVICE" \
  --image "$IMAGE" --region "$REGION" \
  --service-account "$RUNTIME_SA_EMAIL" \
  --add-cloudsql-instances "$SQL_CONNECTION" \
  --set-env-vars "NODE_ENV=production,${DB_ENV},PUBLIC_URL=${PUBLIC_URL},GOOGLE_HOSTED_DOMAIN=${HOSTED_DOMAIN},BOOTSTRAP_ADMIN_EMAIL=${BOOTSTRAP_ADMIN_EMAIL},FILES_BUCKET=${BUCKET},SERVICE_ACCOUNT_EMAIL=${RUNTIME_SA_EMAIL},MAIL_SENDER=${MAIL_SENDER}" \
  --set-secrets "$SECRETS" \
  --min-instances 0 --max-instances 4 --cpu 1 --memory 1Gi \
  --no-cpu-throttling --no-invoker-iam-check \
  --port 8080

say "Checking the app answers"
status="$(curl -s -o /dev/null -w '%{http_code}' "${PUBLIC_URL}/health" || true)"
if [[ "$status" == "200" ]]; then
  echo "OK: ${PUBLIC_URL}"
else
  echo "The app did not answer at ${PUBLIC_URL}/health (HTTP ${status})."
  echo "Actual service address: $(gcloud run services describe "$SERVICE" --region "$REGION" --format 'value(status.url)')"
  exit 1
fi
