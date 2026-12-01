#!/usr/bin/env bash
# Stores the lab's Claude API key in Secret Manager so the app can read requests
# and draft reports. Create the key in the Claude Console first, then run in
# Cloud Shell:
#
#   bash infra/set-claude-key.sh
#
# You paste the key yourself; it is not echoed, written to disk or kept in the
# shell history. Never put the key in chat, email or this repository.
set -euo pipefail
cd "$(dirname "$0")"
source ./config.sh
gcloud config set project "$PROJECT_ID" >/dev/null

read -r -s -p "Claude API key (hidden as you paste): " key
echo
[[ "$key" == sk-ant-* ]] || { echo "That does not look like a Claude API key (it should start with sk-ant-)."; exit 1; }

if gcloud secrets describe "$SECRET_CLAUDE_KEY" >/dev/null 2>&1; then
  printf '%s' "$key" | gcloud secrets versions add "$SECRET_CLAUDE_KEY" --data-file=- >/dev/null
else
  printf '%s' "$key" | gcloud secrets create "$SECRET_CLAUDE_KEY" --replication-policy automatic --data-file=- >/dev/null
fi
unset key

echo "Stored as ${SECRET_CLAUDE_KEY}. Deploy again so the app picks it up."
