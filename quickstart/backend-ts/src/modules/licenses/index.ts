import { ContractId } from '@daml/types';
import type { Pool } from 'pg';
import { AllocationRequest } from '../../../build/generated-daml-bindings/splice-api-token-allocation-request-v2-1.0.0/lib/Splice/Api/Token/AllocationRequestV2/module.js';
import { Allocation } from '../../../build/generated-daml-bindings/splice-api-token-allocation-v2-1.0.0/lib/Splice/Api/Token/AllocationV2/module.js';
import { License, type License_Expire, LicenseRenewalRequest } from '../../daml/licensing.ts';
import type { LedgerConnection } from '../../integrations/ledger/connect.ts';
import { exerciseChoice } from '../../integrations/ledger/exercise.ts';
import { type Contract, decodeContract, findActiveById } from '../../integrations/pqs/contracts.ts';
import type { createTokenRegistry } from '../../integrations/token-registry/client.ts';
import { TokenRegistryError } from '../../integrations/token-registry/error.ts';
import { type RenewalInput, renewalTimestamps, timestampMicros } from './renewal-input.ts';

/** Provides the registry data needed to request and settle a renewal. */
export type RenewalRegistry = ReturnType<typeof createTokenRegistry>;

export interface LicenseRenewalRequestWithAllocationCid {
  renewal: Contract<LicenseRenewalRequest>;
  allocationCid: ContractId<Allocation> | undefined;
}

export interface LicenseWithRenewalRequests {
  license: Contract<License>;
  renewals: LicenseRenewalRequestWithAllocationCid[];
}

interface LicenseRow {
  license_contract_id: string;
  license_payload: unknown;
  renewal_contract_id: string | null;
  renewal_payload: unknown;
  allocation_contract_id: string | null;
}

/**
 * SQL condition matching an allocation to a renewal request through their V2 interface views, as the
 * settlement choice does. Normalizes decimal amounts and deadlines because equivalent values can have
 * different JSON encodings.
 */
const renewalAllocationMatch = `
      allocation.payload->'settlement' = request_view.payload->'settlement'
      AND (request_view.payload->'allocations'->0->>'admin') = ANY(allocation.signatories)
      AND (allocation.payload->'allocation' #- '{transferLegSides,0,amount}' #- '{settlementDeadline}')
        = (request_view.payload->'allocations'->0 #- '{transferLegSides,0,amount}' #- '{settlementDeadline}')
      AND (allocation.payload->'allocation'->'transferLegSides'->0->>'amount')::numeric
        = (request_view.payload->'allocations'->0->'transferLegSides'->0->>'amount')::numeric
      AND (allocation.payload->'allocation'->>'settlementDeadline')::timestamptz
        = (request_view.payload->'allocations'->0->>'settlementDeadline')::timestamptz`;

/**
 * Returns the licenses where the party is user or provider, each with its renewal requests. A request
 * appears once per matching allocation, or once with no allocation when none is funded.
 */
export async function findActiveLicenses(
  pool: Pool,
  party: string,
): Promise<LicenseWithRenewalRequests[]> {
  const { rows } = await pool
    .query<LicenseRow>(
      `
    SELECT license.contract_id AS license_contract_id,
           license.payload AS license_payload,
           renewal.contract_id AS renewal_contract_id,
           renewal.payload AS renewal_payload,
           allocation.contract_id AS allocation_contract_id
    FROM active($1) license
    LEFT JOIN active($2) renewal ON
      license.payload->>'provider' = renewal.payload->>'provider'
      AND license.payload->>'user' = renewal.payload->>'user'
      AND license.payload->>'uuid' = renewal.payload->>'uuid'
      AND license.payload->>'licenseNum' = renewal.payload->>'licenseNum'
    LEFT JOIN active($3) request_view ON request_view.contract_id = renewal.contract_id
    LEFT JOIN active($4) allocation ON ${renewalAllocationMatch}
    WHERE license.payload->>'user' = $5 OR license.payload->>'provider' = $5
    ORDER BY license.contract_id, renewal.contract_id, allocation.contract_id
  `,
      [
        License.templateId.replace(/^#/, ''),
        LicenseRenewalRequest.templateId.replace(/^#/, ''),
        AllocationRequest.templateId.replace(/^#/, ''),
        Allocation.templateId.replace(/^#/, ''),
        party,
      ],
    )
    .catch((cause: unknown) => {
      throw new Error('Failed to list active licenses', { cause });
    });

  const licenses = new Map<string, LicenseWithRenewalRequests>();
  for (const row of rows) {
    let entry = licenses.get(row.license_contract_id);
    if (!entry) {
      entry = {
        license: decodeContract(License, {
          contract_id: row.license_contract_id,
          payload: row.license_payload,
        }),
        renewals: [],
      };
      licenses.set(row.license_contract_id, entry);
    }
    if (row.renewal_contract_id !== null) {
      // Keep every matching allocation so the caller can select a funded one.
      entry.renewals.push({
        renewal: decodeContract(LicenseRenewalRequest, {
          contract_id: row.renewal_contract_id,
          payload: row.renewal_payload,
        }),
        allocationCid:
          row.allocation_contract_id === null
            ? undefined
            : ContractId(Allocation).decoder.runWithException(row.allocation_contract_id),
      });
    }
  }
  return [...licenses.values()];
}

/** Returns undefined for a missing allocation and null for one with unrelated terms. */
export async function findActiveRenewalAllocation(
  pool: Pool,
  renewalId: ContractId<LicenseRenewalRequest>,
  allocationId: string,
) {
  const { rows } = await pool
    .query<{ contract_id: string; payload: unknown; matches_renewal: boolean }>(
      `SELECT allocation.contract_id, allocation.payload,
              COALESCE((${renewalAllocationMatch}), false) AS matches_renewal
       FROM active($1) allocation
       LEFT JOIN active($2) request_view ON request_view.contract_id = $3
       WHERE allocation.contract_id = $4`,
      [
        Allocation.templateId.replace(/^#/, ''),
        AllocationRequest.templateId.replace(/^#/, ''),
        renewalId,
        allocationId,
      ],
    )
    .catch((cause: unknown) => {
      throw new Error('Failed to find the funded renewal allocation', { cause });
    });
  if (rows.length > 1) throw new Error('Multiple active PQS contracts for the renewal allocation');
  const [allocation] = rows;
  if (!allocation) return undefined;
  return allocation.matches_renewal ? decodeContract(Allocation, allocation) : null;
}

function licenseNumber(value: string) {
  const number = Number(value);
  if (!Number.isSafeInteger(number))
    throw new Error('License number exceeds the safe integer range');
  return number;
}

function renewalFeeAmount(value: string) {
  if (
    !/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value) ||
    !Number.isFinite(Number(value))
  ) {
    throw new Error('Invalid renewal fee amount');
  }
  // Node 24 supports raw JSON numbers, but the ES2024 typings do not expose rawJSON.
  return (JSON as JSON & { rawJSON(value: string): object }).rawJSON(value);
}

export async function listLicenses(pool: Pool, party: string) {
  const contracts = await findActiveLicenses(pool, party);
  const now = BigInt(Date.now()) * 1000n;

  return contracts
    .map(({ license: { contractId, payload }, renewals }) => ({
      contractId,
      provider: payload.provider,
      user: payload.user,
      uuid: payload.uuid,
      licenseNum: licenseNumber(payload.licenseNum),
      params: { meta: { data: payload.params.meta.values } },
      expiresAt: payload.expiresAt,
      isExpired: timestampMicros(payload.expiresAt) <= now,
      renewalRequests: renewals
        .map((entry) => ({
          ...entry,
          requestedAtMicros: timestampMicros(entry.renewal.payload.requestedAt),
        }))
        .sort((a, b) => Number(a.requestedAtMicros - b.requestedAtMicros))
        .map(({ renewal: { contractId, payload }, allocationCid }) => ({
          contractId,
          provider: payload.provider,
          user: payload.user,
          uuid: payload.uuid,
          licenseNum: licenseNumber(payload.licenseNum),
          licenseFeeAmount: renewalFeeAmount(payload.licenseFeeAmount),
          licenseFeeInstrument: payload.licenseFeeInstrumentId.id,
          licenseExtensionDuration: `${BigInt(payload.licenseExtensionDuration.microseconds) / 86_400_000_000n} days`,
          requestedAt: payload.requestedAt,
          settleBefore: payload.settleBefore,
          description: payload.description,
          requestId: payload.requestId,
          settleDeadlinePassed: timestampMicros(payload.settleBefore) <= now,
          allocationCid,
        })),
    }))
    .sort((a, b) => {
      if (a.user === b.user) return a.licenseNum - b.licenseNum;
      return a.user < b.user ? -1 : 1;
    });
}

export async function expireLicense(
  pool: Pool,
  ledger: LedgerConnection,
  providerParty: string,
  {
    contractId,
    commandId,
    party,
    meta,
  }: {
    contractId: string;
    commandId: string;
    party: string;
    meta: License_Expire['meta'];
  },
) {
  const license = await findActiveById(pool, License, contractId);
  if (!license) return 'missing';

  const { user, provider } = license.payload;
  if (
    (party !== user && party !== provider) ||
    (providerParty !== user && providerParty !== provider)
  )
    return 'forbidden';

  const values =
    party === providerParty ? meta.values : { ...meta.values, Note: 'Triggered by user request' };
  await exerciseChoice(ledger, {
    contractId: license.contractId,
    choice: License.License_Expire,
    argument: { actor: providerParty, meta: { values } },
    commandId,
    actAs: [providerParty],
    readAs: [providerParty],
  });
  return 'expired';
}

/** Withdraws an active allocation request that the provider executes, using its ledger authority. */
export async function withdrawLicenseRenewalRequest(
  pool: Pool,
  ledger: LedgerConnection,
  provider: string,
  contractId: string,
  commandId: string,
) {
  const request = await findActiveById(pool, AllocationRequest, contractId);
  if (!request) return 'missing';
  if (!request.payload.settlement.executors.includes(provider)) return 'forbidden';

  await exerciseChoice(ledger, {
    contractId: request.contractId,
    choice: AllocationRequest.AllocationRequest_Withdraw,
    argument: {
      actors: [provider],
      extraArgs: { context: { values: {} }, meta: { values: {} } },
    },
    commandId,
    actAs: [provider],
    readAs: [provider],
  });
  return 'withdrawn';
}

/** Creates a renewal request without consuming the license. */
export async function requestLicenseRenewal(
  pool: Pool,
  ledger: LedgerConnection,
  registry: Pick<RenewalRegistry, 'getRegistryAdminId'> | undefined,
  providerParty: string,
  contractId: string,
  commandId: string,
  input: RenewalInput,
) {
  if (!renewalTimestamps(input.settlementMicros)) return 'invalid-deadline';
  const license = await findActiveById(pool, License, contractId);
  if (!license) return 'missing';
  if (license.payload.provider !== providerParty) return 'forbidden';
  if (!registry) throw new TokenRegistryError('Token Registry is not configured');

  const admin = await registry.getRegistryAdminId();
  // Start the settlement window after retrieving the contracts and registry metadata.
  const timestamps = renewalTimestamps(input.settlementMicros);
  if (!timestamps) return 'invalid-deadline';
  await exerciseChoice(ledger, {
    contractId: license.contractId,
    choice: License.License_Renew,
    argument: {
      // Makes repeated submissions of one command recognizable on the ledger.
      requestId: commandId,
      licenseFeeInstrumentId: { admin, id: 'Amulet' },
      licenseFeeAmount: input.feeAmount,
      licenseExtensionDuration: { microseconds: input.extensionMicros },
      ...timestamps,
      description: input.description,
    },
    commandId,
    actAs: [providerParty],
    readAs: [providerParty],
  });
  return 'created';
}
