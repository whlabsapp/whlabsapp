#!/usr/bin/env bash
# One-time project setup. Run in Cloud Shell as a project Owner:
#
#   bash infra/bootstrap.sh
#
# Creates everything EXCEPT the database (see create-database.sh), so nothing
# here starts a monthly charge. Safe to run again; it skips what already exists.
set -euo pipefail
cd "$(dirname "$0")"
source ./config.sh

say() { printf '\n== %s\n' "$*"; }

gcloud config set project "$PROJECT_ID" >/dev/null

say "Turning on the Google Cloud services the app uses"
gcloud services enable \
  run.googleapis.com \
  sqladmin.googleapis.com \
  secretmanager.googleapis.com \
  artifactregistry.googleapis.com \
  iam.googleapis.com \
  iamcredentials.googleapis.com \
  sts.googleapis.com \
  storage.googleapis.com \
  cloudscheduler.googleapis.com \
  gmail.googleapis.com \
  sheets.googleapis.com

say "Container image repository"
gcloud artifacts repositories describe "$AR_REPO" --location "$REGION" >/dev/null 2>&1 ||
  gcloud artifacts repositories create "$AR_REPO" --location "$REGION" \
    --repository-format docker --description "whlabsapp container images"

say "Service accounts"
for sa in "$RUNTIME_SA:WH Labs app (runtime)" "$DEPLOY_SA:WH Labs app (GitHub deploys)"; do
  name="${sa%%:*}"; title="${sa#*:}"
  gcloud iam service-accounts describe "${name}@${PROJECT_ID}.iam.gserviceaccount.com" >/dev/null 2>&1 ||
    gcloud iam service-accounts create "$name" --display-name "$title"
done
# A new service account can take a few seconds to become usable.
sleep 10

say "What the app itself may do: reach the database, read its secrets"
for role in roles/cloudsql.client roles/secretmanager.secretAccessor; do
  gcloud projects add-iam-policy-binding "$PROJECT_ID" --quiet --condition None \
    --member "serviceAccount:${RUNTIME_SA_EMAIL}" --role "$role" >/dev/null
done

say "File storage bucket (private)"
gcloud storage buckets describe "gs://${BUCKET}" >/dev/null 2>&1 ||
  gcloud storage buckets create "gs://${BUCKET}" --location "$REGION" \
    --uniform-bucket-level-access --public-access-prevention
gcloud storage buckets add-iam-policy-binding "gs://${BUCKET}" --quiet \
  --member "serviceAccount:${RUNTIME_SA_EMAIL}" --role roles/storage.objectAdmin >/dev/null

say "Session secret (generated here, never shown)"
gcloud secrets describe "$SECRET_SESSION" >/dev/null 2>&1 ||
  openssl rand -base64 48 | tr -d '\n' |
    gcloud secrets create "$SECRET_SESSION" --replication-policy automatic --data-file=-

say "What GitHub may do: push images and deploy this one service"
# secretmanager.viewer lets it see which secrets exist, not read their values.
for role in roles/run.admin roles/cloudsql.viewer roles/secretmanager.viewer; do
  gcloud projects add-iam-policy-binding "$PROJECT_ID" --quiet --condition None \
    --member "serviceAccount:${DEPLOY_SA_EMAIL}" --role "$role" >/dev/null
done
gcloud artifacts repositories add-iam-policy-binding "$AR_REPO" --location "$REGION" --quiet \
  --member "serviceAccount:${DEPLOY_SA_EMAIL}" --role roles/artifactregistry.writer >/dev/null
gcloud iam service-accounts add-iam-policy-binding "$RUNTIME_SA_EMAIL" --quiet \
  --member "serviceAccount:${DEPLOY_SA_EMAIL}" --role roles/iam.serviceAccountUser >/dev/null

say "Trust between GitHub and this project (no keys are created or stored)"
gcloud iam workload-identity-pools describe "$WIF_POOL" --location global >/dev/null 2>&1 ||
  gcloud iam workload-identity-pools create "$WIF_POOL" --location global \
    --display-name "GitHub Actions"
gcloud iam workload-identity-pools providers describe "$WIF_PROVIDER" \
  --location global --workload-identity-pool "$WIF_POOL" >/dev/null 2>&1 ||
  gcloud iam workload-identity-pools providers create-oidc "$WIF_PROVIDER" \
    --location global --workload-identity-pool "$WIF_POOL" \
    --display-name "whlabsapp repository" \
    --issuer-uri "https://token.actions.githubusercontent.com" \
    --attribute-mapping "google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.ref=assertion.ref" \
    --attribute-condition "assertion.repository == '${GITHUB_REPO}' && assertion.ref == 'refs/heads/main'"

if ! gcloud iam service-accounts add-iam-policy-binding "$DEPLOY_SA_EMAIL" --quiet \
  --role roles/iam.workloadIdentityUser \
  --member "principalSet://iam.googleapis.com/projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${WIF_POOL}/attribute.repository/${GITHUB_REPO}" >/dev/null; then
  cat <<EOF

!! Could not let the GitHub repository act as ${DEPLOY_SA_EMAIL}.
   If the error above mentions an organization policy (domain restricted sharing),
   stop here and send that error message back; the rest of the setup is done.
EOF
  exit 1
fi

cat <<EOF

Done. Nothing billable was created by this script beyond a few cents of storage.

Next:
  1. bash infra/create-database.sh      (starts the monthly database charge)
  2. bash infra/set-google-signin.sh    (after creating the sign-in client; see README)
  3. Run the "Deploy" workflow on GitHub (Actions tab), or: bash infra/deploy.sh

The app's address will be:
  ${PUBLIC_URL}
EOF
