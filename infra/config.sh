# Shared settings for the setup and deploy scripts. Nothing secret lives here.
# shellcheck shell=bash

PROJECT_ID="whlabsapp-516219"
PROJECT_NUMBER="1026695848568"
REGION="us-south1"                       # Dallas, the closest region to Houston

SERVICE="whlabsapp"                      # Cloud Run service
SETUP_JOB="whlabsapp-setup"              # Cloud Run job that applies database migrations
AR_REPO="whlabsapp"                      # Artifact Registry repository for container images
IMAGE_BASE="${REGION}-docker.pkg.dev/${PROJECT_ID}/${AR_REPO}/app"

RUNTIME_SA="whlabsapp-run"               # what the app runs as
DEPLOY_SA="whlabsapp-deploy"             # what GitHub deploys as
RUNTIME_SA_EMAIL="${RUNTIME_SA}@${PROJECT_ID}.iam.gserviceaccount.com"
DEPLOY_SA_EMAIL="${DEPLOY_SA}@${PROJECT_ID}.iam.gserviceaccount.com"

SQL_INSTANCE="whlabsapp-db"
SQL_CONNECTION="${PROJECT_ID}:${REGION}:${SQL_INSTANCE}"
DB_NAME="whlabsapp"
DB_USER="whlabsapp"

BUCKET="${PROJECT_ID}-files"

GITHUB_REPO="whlabsapp/whlabsapp"
WIF_POOL="github"
WIF_PROVIDER="whlabsapp-repo"

HOSTED_DOMAIN="whlabs.com"
BOOTSTRAP_ADMIN_EMAIL="orders@whlabs.com"
MAIL_SENDER="orders@whlabs.com"          # invitations are sent from this mailbox

# Cloud Run gives every service this fixed address.
PUBLIC_URL="https://${SERVICE}-${PROJECT_NUMBER}.${REGION}.run.app"

# Secret Manager names
SECRET_SESSION="session-secret"
SECRET_DB_PASSWORD="db-password"
SECRET_GOOGLE_ID="google-oauth-client-id"
SECRET_GOOGLE_SECRET="google-oauth-client-secret"
SECRET_CLAUDE_KEY="claude-api-key"
