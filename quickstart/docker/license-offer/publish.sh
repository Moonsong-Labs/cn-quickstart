#!/bin/bash
# Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
# SPDX-License-Identifier: 0BSD

# Creates the license offer as the app provider. The `splice-onboarding` container runs this script
# at each start, and the app sells the newest offer. To change the price, edit the values below and
# restart.
# CAUTION: This signs with the admin user of the provider's node. Do not do this in production.

set -eo pipefail

source /app/utils.sh

PLAN=basic
FEE=100
DAYS=30

registry() {
  local path=$1
  shift
  curl -fsS --retry 5 -H 'Content-Type: application/json' "${OFFER_REGISTRY_URL}/registry/${path}" "$@"
}

admin=$(registry metadata/v1/info | jq -r .adminId)

factory_request=$(jq -n --arg provider "$APP_PROVIDER_PARTY" --arg admin "$admin" --arg fee "$FEE" '
  {values: {}} as $meta | {owner: $provider, provider: null, id: ""} as $account | {
    choiceArguments: {
      actors: [$provider],
      settlement: {executors: [$provider], id: "license-fee", cid: null, meta: $meta},
      allocation: {
        admin: $admin,
        authorizer: $account,
        transferLegSides: [{
          transferLegId: "licenseFeePayment", side: "SenderSide", otherside: $account,
          amount: $fee, instrumentId: "Amulet", meta: $meta
        }],
        settlementDeadline: null, nextIterationFunding: null, committed: false, meta: $meta
      },
      requestedAt: (now | todate),
      inputHoldingCids: [],
      extraArgs: {context: $meta, meta: $meta}
    }
  }')
factory=$(registry allocation-instruction/v2/allocation-factory --data-raw "$factory_request" | jq -r .factoryId)

# One Amulet contract implements both factories. Another registry can need a separate lookup.
create_offer=$(jq -n --arg provider "$APP_PROVIDER_PARTY" --arg admin "$admin" --arg factory "$factory" \
  --arg plan "$PLAN" --arg fee "$FEE" --argjson days "$DAYS" --arg id "license-offer-$(date +%s)" '{
    commandId: $id,
    actAs: [$provider],
    commands: [{
      CreateCommand: {
        templateId: "#quickstart-licensing:Licensing.LicenseOffer:LicenseOffer",
        createArguments: {
          provider: $provider,
          params: {meta: {values: {plan: $plan}}},
          fee: $fee,
          feeInstrumentId: {admin: $admin, id: "Amulet"},
          licenseDuration: {microseconds: ($days * 86400000000 | tostring)},
          allocationFactory: $factory,
          settlementFactory: $factory
        }
      }
    }]
  }')
curl_check "http://${OFFER_LEDGER}/v2/commands/submit-and-wait" "$APP_PROVIDER_PARTICIPANT_ADMIN_TOKEN" \
  "application/json" --data-raw "$create_offer"
