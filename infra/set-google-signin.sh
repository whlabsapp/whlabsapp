#!/usr/bin/env bash
# Stores the Google sign-in client's ID and secret in Secret Manager.
# Create the client first (README, "Google sign-in"), then run in Cloud Shell:
#
#   bash infra/set-google-signin.sh
#
# You paste the two values yourself; they are not echoed or written to disk.
set -euo pipefail
cd "$(dirname "$0")"
source ./config.sh
gcloud config set project "$PROJECT_ID" >/dev/null

store() { # name value
  if gcloud secrets describe "$1" >/dev/null 2>&1; then
    printf '%s' "$2" | gcloud secrets versions add "$1" --data-file=- >/dev/null
  else
    printf '%s' "$2" | gcloud secrets create "$1" --replication-policy automatic --data-file=- >/dev/null
  fi
  echo "stored $1"
}

read -r -p "Client ID (ends in .apps.googleusercontent.com): " client_id
read -r -s -p "Client secret (hidden as you paste): " client_secret
echo
[[ "$client_id" == *.apps.googleusercontent.com ]] || { echo "That does not look like a client ID."; exit 1; }
[[ -n "$client_secret" ]] || { echo "No secret entered."; exit 1; }

store "$SECRET_GOOGLE_ID" "$client_id"
store "$SECRET_GOOGLE_SECRET" "$client_secret"
unset client_secret

echo
echo "Done. Deploy again so the app picks these up."
