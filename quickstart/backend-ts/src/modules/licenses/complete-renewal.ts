// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { isJsCantonError } from '@canton-network/core-ledger-client';
import type { Pool } from 'pg';
import { License, LicenseRenewalRequest } from '../../daml/licensing.ts';
import type { LedgerConnection } from '../../integrations/ledger/connect.ts';
import { LedgerApiError } from '../../integrations/ledger/error.ts';
import { exerciseChoice } from '../../integrations/ledger/exercise.ts';
import { findActiveById } from '../../integrations/pqs/contracts.ts';
import { mergeDisclosedContracts } from '../../integrations/token-registry/client.ts';
import { TokenRegistryError } from '../../integrations/token-registry/error.ts';
import { findActiveRenewalAllocation, type RenewalRegistry } from './index.ts';
import { timestampMicros } from './renewal-input.ts';

/** Identifies the license, funded renewal request, and command being completed. */
interface CompletionInput {
  licenseId: string;
  renewalRequestContractId: string;
  allocationContractId: string;
  commandId: string;
}

/** The replacement license ID, or why the renewal was refused. Every refusal leaves the ledger unchanged. */
type CompletionResult =
  | { kind: 'completed'; licenseId: string }
  | { kind: 'invalid' | 'forbidden' | 'missing' | 'expired'; message: string };

/** Prepares both factory contexts and completes the renewal in one confirmed ledger transaction. */
export async function completeLicenseRenewal(
  pool: Pool,
  ledger: LedgerConnection,
  registry:
    | Pick<RenewalRegistry, 'getAllocationFactoryContext' | 'getSettlementFactoryContext'>
    | undefined,
  provider: string,
  input: CompletionInput,
): Promise<CompletionResult> {
  const renewal = await findActiveById(pool, LicenseRenewalRequest, input.renewalRequestContractId);
  if (!renewal)
    return {
      kind: 'missing',
      message:
        'Renewal request not found. It may already have been completed or withdrawn; refresh to check.',
    };

  const terms = renewal.payload;
  if (terms.provider !== provider)
    return { kind: 'forbidden', message: 'Only the provider can complete renewal' };
  const deadline = timestampMicros(terms.settleBefore);
  /** True from the settlement deadline onwards. Reads the clock on each call, because lookups take time. */
  const isExpired = () => deadline <= BigInt(Date.now()) * 1_000n;
  const expired = { kind: 'expired', message: 'Renewal settlement deadline has passed' } as const;
  if (isExpired()) return expired;

  const license = await findActiveById(pool, License, input.licenseId);
  if (!license) return { kind: 'missing', message: 'License not found' };
  if (license.payload.provider !== provider)
    return { kind: 'forbidden', message: 'Only the provider can complete renewal' };
  if (
    license.payload.user !== terms.user ||
    license.payload.uuid !== terms.uuid ||
    license.payload.licenseNum !== terms.licenseNum
  )
    return { kind: 'invalid', message: 'License does not match the renewal request' };

  const allocation = await findActiveRenewalAllocation(
    pool,
    renewal.contractId,
    input.allocationContractId,
  );
  if (allocation === undefined) return { kind: 'missing', message: 'Allocation not found' };
  const invalidAllocation = {
    kind: 'invalid',
    message: 'Allocation does not match the renewal request',
  } as const;
  if (allocation === null) return invalidAllocation;
  const { allocation: senderSpec, settlement } = allocation.payload;
  const [side] = senderSpec.transferLegSides;
  if (
    !side ||
    senderSpec.transferLegSides.length !== 1 ||
    side.side !== 'SenderSide' ||
    side.otherside.owner !== provider ||
    senderSpec.authorizer.owner !== terms.user ||
    senderSpec.admin !== terms.licenseFeeInstrumentId.admin ||
    side.instrumentId !== terms.licenseFeeInstrumentId.id ||
    settlement.id !== terms.requestId ||
    settlement.cid?.toString() !== terms.settlementReference.toString()
  )
    return invalidAllocation;
  if (isExpired()) return expired;
  if (!registry) throw new TokenRegistryError('Token Registry is not configured');

  const sender = senderSpec.authorizer;
  const receiver = side.otherside;
  const actors = [provider];
  const { amount, instrumentId, transferLegId, meta } = side;
  const [receipt, batch] = await Promise.all([
    registry.getAllocationFactoryContext({
      settlement,
      allocation: {
        admin: senderSpec.admin,
        authorizer: receiver,
        transferLegSides: [{ ...side, side: 'ReceiverSide', otherside: sender }],
        settlementDeadline: senderSpec.settlementDeadline,
        nextIterationFunding: null,
        committed: false,
        meta: { values: {} },
      },
      requestedAt: new Date().toISOString(),
      inputHoldingCids: [],
      actors,
    }),
    // The ledger choice creates the receipt allocation and adds it to the batch.
    registry.getSettlementFactoryContext({
      settlement,
      transferLegs: [{ transferLegId, sender, receiver, amount, instrumentId, meta }],
      allocations: [
        {
          allocationCid: allocation.contractId,
          extraTransferLegSides: [],
          nextIterationFunding: null,
        },
      ],
      actors,
    }),
  ]);
  if (isExpired()) return expired;

  return exerciseChoice(ledger, {
    contractId: renewal.contractId,
    choice: LicenseRenewalRequest.LicenseRenewalRequest_CompleteRenewal,
    argument: {
      allocationCid: allocation.contractId,
      allocationFactory: receipt.factoryId,
      allocationExtraArgs: receipt.extraArgs,
      settlementFactory: batch.factoryId,
      licenseCid: license.contractId,
      extraArgs: batch.extraArgs,
    },
    disclosedContracts: mergeDisclosedContracts(
      receipt.disclosedContracts,
      batch.disclosedContracts,
    ),
    commandId: input.commandId,
    actAs: actors,
    readAs: actors,
  }).then(
    (licenseId) => ({ kind: 'completed', licenseId }),
    (error: unknown) => {
      // Canton can reach the deadline between the HTTP check and command interpretation.
      if (
        error instanceof LedgerApiError &&
        isJsCantonError(error.cause) &&
        error.cause.code === 'DAML_FAILURE' &&
        error.cause.context?.error_id === 'stdlib.daml.com/deadline-exceeded'
      )
        return expired;
      throw error;
    },
  );
}
