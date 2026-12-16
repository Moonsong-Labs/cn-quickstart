#!/bin/bash
# Copyright (c) 2026 Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
# SPDX-License-Identifier: Apache-2.0

set -euo pipefail

. /onboarding/backend-service/on/backend-service.sh

# Onboarding supplies an OAuth client user ID or a shared-secret username for ledger calls.
if [ "$AUTH_MODE" = oauth2 ]; then
  export LEDGER_API_USER_ID="$AUTH_APP_PROVIDER_BACKEND_USER_ID"
else
  export LEDGER_API_USER_ID="$AUTH_APP_PROVIDER_BACKEND_USER_NAME"
fi

# Use the onboarding registry endpoint unless the operator supplied an override.
export TOKEN_REGISTRY_URL="${TOKEN_REGISTRY_URL:-$REGISTRY_BASE_URI}"
# Scan serves the registry, so the rewards page reads Scan at the same address unless overridden.
export SCAN_URL="${SCAN_URL:-$REGISTRY_BASE_URI}"
exec node src/server.ts
