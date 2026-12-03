#!/usr/bin/env bash
# One-time setup so the app can send email (invitations) from the lab's own
# mailbox. Run in Cloud Shell:
#
#   bash infra/enable-mail.sh
#
# It switches on two Google APIs and lets the app sign its own mail requests.
# Then it prints the two values a Google Workspace SUPER ADMIN has to paste into
# admin.google.com once. No password or key is created or stored anywhere.
set -euo pipefail
cd "$(dirname "$0")"
source ./config.sh
gcloud config set project "$PROJECT_ID" >/dev/null

echo "Switching on the Gmail and IAM Credentials APIs…"
gcloud services enable gmail.googleapis.com iamcredentials.googleapis.com

echo "Letting the app sign requests as itself…"
gcloud iam service-accounts add-iam-policy-binding "$RUNTIME_SA_EMAIL" \
  --member "serviceAccount:${RUNTIME_SA_EMAIL}" --role roles/iam.serviceAccountTokenCreator >/dev/null

CLIENT_ID="$(gcloud iam service-accounts describe "$RUNTIME_SA_EMAIL" --format='value(uniqueId)')"
cat <<TEXT

Done on the Google Cloud side. One step is left, in Google Workspace:

  1. Sign in to https://admin.google.com as a super admin.
  2. Go to Security > Access and data control > API controls > Manage Domain Wide Delegation.
  3. Press "Add new" and enter:
       Client ID:     ${CLIENT_ID}
       OAuth scopes:  https://www.googleapis.com/auth/gmail.send
  4. Press Authorize.

This lets the app send mail as ${MAIL_SENDER} and nothing else: it cannot read
any mailbox. It can take a few minutes to take effect. Then deploy the app again
and use "Invite" on the People list.
TEXT
