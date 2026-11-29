#!/usr/bin/env bash
# Creates the PostgreSQL database. Run in Cloud Shell after bootstrap.sh:
#
#   bash infra/create-database.sh
#
# THIS STARTS A MONTHLY CHARGE on the project's billing account: the database
# server runs all the time, even when nobody is using the app.
# Takes about 10 minutes. Safe to run again.
set -euo pipefail
cd "$(dirname "$0")"
source ./config.sh

say() { printf '\n== %s\n' "$*"; }
gcloud config set project "$PROJECT_ID" >/dev/null

if gcloud sql instances describe "$SQL_INSTANCE" >/dev/null 2>&1; then
  say "Database server ${SQL_INSTANCE} already exists"
else
  say "Creating database server ${SQL_INSTANCE} (about 10 minutes)"
  # Smallest shared-core size; nightly backups kept, plus point-in-time recovery
  # so a bad change can be rolled back to any minute in the last week.
  gcloud sql instances create "$SQL_INSTANCE" \
    --database-version POSTGRES_16 \
    --edition enterprise \
    --tier db-f1-micro \
    --region "$REGION" \
    --storage-type SSD --storage-size 10 --storage-auto-increase \
    --backup-start-time 09:00 \
    --enable-point-in-time-recovery \
    --deletion-protection
fi

say "Database ${DB_NAME}"
gcloud sql databases describe "$DB_NAME" --instance "$SQL_INSTANCE" >/dev/null 2>&1 ||
  gcloud sql databases create "$DB_NAME" --instance "$SQL_INSTANCE"

say "Database login for the app (password generated here, stored only in Secret Manager)"
if gcloud secrets describe "$SECRET_DB_PASSWORD" >/dev/null 2>&1; then
  echo "Secret ${SECRET_DB_PASSWORD} already exists; leaving the login as it is."
else
  password="$(openssl rand -base64 36 | tr -d '/+=\n')"
  if gcloud sql users list --instance "$SQL_INSTANCE" --format 'value(name)' | grep -qx "$DB_USER"; then
    gcloud sql users set-password "$DB_USER" --instance "$SQL_INSTANCE" --password "$password"
  else
    gcloud sql users create "$DB_USER" --instance "$SQL_INSTANCE" --password "$password"
  fi
  printf '%s' "$password" |
    gcloud secrets create "$SECRET_DB_PASSWORD" --replication-policy automatic --data-file=-
  unset password
fi

cat <<EOF

Done. The database is running and billing has started for it.
To stop the charge later the server has to be deleted (it is protected against
accidental deletion; that protection must be switched off first).
EOF
