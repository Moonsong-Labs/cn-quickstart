#!/bin/bash
# Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
# SPDX-License-Identifier: 0BSD
#
# DevNet adaptation: Uses external participant endpoint instead of local canton container
# Gets party from validator API since splice-node manages its own users

set -eo pipefail

source /app/utils.sh

# DevNet only supports oauth2 mode
if [ "$AUTH_MODE" = "oauth2" ]; then
  APP_PROVIDER_PARTICIPANT_ADMIN_TOKEN=$(get_admin_token "$AUTH_APP_PROVIDER_VALIDATOR_CLIENT_SECRET" "$AUTH_APP_PROVIDER_VALIDATOR_CLIENT_ID" "$AUTH_APP_PROVIDER_TOKEN_URL")
  export APP_PROVIDER_PARTICIPANT_ADMIN_TOKEN

  # The validator exposes its own party, which the backend acts as.
  APP_PROVIDER_PARTY=$(curl -sf "http://${VALIDATOR_HOST}:${VALIDATOR_PORT}/api/validator/v0/validator-user" | jq -er '.party_id | select(type == "string" and length > 0)')
  export APP_PROVIDER_PARTY

  # Write shared file for backend-service to source during startup
  # This exports APP_PROVIDER_PARTY env var to the backend-service container
  share_file "backend-service/on/backend-service.sh" <<EOF
export APP_PROVIDER_PARTY=${APP_PROVIDER_PARTY}
EOF

  echo "Created shared file for backend-service with APP_PROVIDER_PARTY"

else
  echo "ERROR: DevNet only supports oauth2 mode" >&2
  exit 1
fi
