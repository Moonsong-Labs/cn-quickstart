#!/bin/sh
# Copyright (c) 2026 Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
# SPDX-License-Identifier: Apache-2.0

set -eu

. /onboarding/backend-service/on/backend-service.sh

if [ "$AUTH_MODE" = oauth2 ]; then
  export LEDGER_API_USER_ID="$AUTH_APP_PROVIDER_BACKEND_USER_ID"
else
  export LEDGER_API_USER_ID="$AUTH_APP_PROVIDER_BACKEND_USER_NAME"
fi

export TOKEN_REGISTRY_URL="${TOKEN_REGISTRY_URL:-$REGISTRY_BASE_URI}"
exec bun --no-env-file /app/dist/server.js
