// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { ContractId } from '@daml/types';
import { Pool } from 'pg';
import { afterEach, expect, test, vi } from 'vitest';
import { AllocationFactory } from '../build/generated-daml-bindings/splice-api-token-allocation-instruction-v2-1.0.0/lib/Splice/Api/Token/AllocationInstructionV2/module.js';
import { SettlementFactory } from '../build/generated-daml-bindings/splice-api-token-allocation-v2-1.0.0/lib/Splice/Api/Token/AllocationV2/module.js';
import { createApp } from '../src/app.ts';
import { readApplicationConfig } from '../src/config/application.ts';
import { LicenseRenewalRequest, RenewalSettlementReference } from '../src/daml/licensing.ts';
import type { RenewalRegistry } from '../src/modules/licenses/index.ts';
import { appDependencies } from './fixtures/dependencies.ts';

const pools: Pool[] = [];
afterEach(async () => Promise.all(pools.splice(0).map((pool) => pool.end())));

const provider = 'provider::test';
const user = 'user::test';
const licenseId = 'license-cid';
const renewalId = 'renewal-cid';
const allocationId = 'allocation-cid';
const commandId = 'complete-renewal-command';
const settlementReference = ContractId(RenewalSettlementReference).decoder.runWithException(
  'settlement-reference-cid',
);

const licensePayload = {
  provider,
  user,
  uuid: '00000000-0000-4000-8000-000000000001',
  licenseNum: '1',
  expiresAt: '2027-01-01T00:00:00Z',
  params: { meta: { values: {} } },
};
const renewalPayload = {
  requestId: 'stable-request-id',
  provider,
  user,
  uuid: licensePayload.uuid,
  licenseNum: licensePayload.licenseNum,
  licenseFeeAmount: '12.3400000000',
  licenseFeeInstrumentId: { admin: 'registry::admin', id: 'Amulet' },
  licenseExtensionDuration: { microseconds: '86400000000' },
  settleBefore: '2030-12-03T15:00:00.123456Z',
  requestedAt: '2026-12-03T12:00:00.123456Z',
  description: 'Renewal test',
  settlementReference,
  originalRequestCid: null,
};
const settlement = {
  id: renewalPayload.requestId,
  cid: settlementReference,
  executors: [provider],
  meta: { values: {} },
};
const allocationPayload = {
  originalAllocationCid: null,
  settlement,
  allocation: {
    admin: 'registry::admin',
    authorizer: { owner: user, provider: null, id: '' },
    transferLegSides: [
      {
        transferLegId: 'fee-leg',
        side: 'SenderSide',
        otherside: { owner: provider, provider: null, id: '' },
        amount: '12.3400000000',
        instrumentId: 'Amulet',
        meta: { values: {} },
      },
    ],
    settlementDeadline: '2030-12-03T15:00:00.123456Z',
    nextIterationFunding: null,
    committed: false,
    meta: { values: {} },
  },
  holdingCids: [],
  createdAt: '2026-12-03T12:00:00Z',
  numIterations: '0',
  expiresAt: null,
  availableActions: [],
  meta: { values: {} },
};

const disclosure = (cid: string) => ({
  templateId: 'package:Module:Template',
  contractId: cid,
  createdEventBlob: 'AQID',
  synchronizerId: 'synchronizer::test',
});

const receiptArgs = { context: { values: {} }, meta: { values: { factory: 'receipt' } } };
const batchArgs = { context: { values: {} }, meta: { values: { factory: 'batch' } } };

/**
 * Builds an app whose PQS returns `rows` by contract ID, and whose registry and ledger calls succeed.
 * `failQuery` makes every lookup throw. `matchesRenewal` sets whether the allocation fits the request.
 */
function completionApp(
  options: { rows?: Record<string, unknown>; failQuery?: boolean; matchesRenewal?: boolean } = {},
) {
  const pool = new Pool({
    host: '127.0.0.1',
    database: 'pqs-test',
    user: 'test',
    password: 'test',
  });
  pools.push(pool);
  const query = vi
    .spyOn(pool, 'query')
    .mockImplementation(async (sql: unknown, values?: unknown) => {
      if (options.failQuery) throw new Error('private PQS diagnostic');
      const isAllocationLookup = typeof sql === 'string' && sql.includes('matches_renewal');
      const id = Array.isArray(values) ? String(values[isAllocationLookup ? 3 : 1]) : '';
      const payload = options.rows?.[id];
      return {
        rows:
          payload === undefined
            ? []
            : [
                {
                  contract_id: id,
                  payload,
                  ...(isAllocationLookup
                    ? { matches_renewal: options.matchesRenewal ?? true }
                    : {}),
                },
              ],
      } as never;
    });
  const getAllocationFactoryContext = vi.fn(async () => ({
    factoryId: ContractId(AllocationFactory).decoder.runWithException('allocation-factory-cid'),
    extraArgs: receiptArgs,
    disclosedContracts: [disclosure('shared-disclosure')],
  }));
  const getSettlementFactoryContext = vi.fn(async () => ({
    factoryId: ContractId(SettlementFactory).decoder.runWithException('settlement-factory-cid'),
    extraArgs: batchArgs,
    disclosedContracts: [disclosure('shared-disclosure'), disclosure('settlement-disclosure')],
  }));
  const registry = {
    getRegistryAdminId: vi.fn(async () => 'registry::admin'),
    getAllocationFactoryContext,
    getSettlementFactoryContext,
  } satisfies RenewalRegistry;
  const post = vi.fn(async () => ({
    transaction: {
      updateId: 'complete-update',
      events: [
        {
          ExercisedEvent: {
            contractId: renewalId,
            choice: LicenseRenewalRequest.LicenseRenewalRequest_CompleteRenewal.choiceName,
            nodeId: 0,
            exerciseResult: 'new-license-cid',
          },
        },
      ],
    },
  }));
  const application = readApplicationConfig({
    AUTH_MODE: 'shared-secret',
    APP_PROVIDER_PARTY: provider,
  });
  const app = createApp({
    ...appDependencies,
    application,
    pqs: pool,
    registry,
    ledger: {
      ...appDependencies.ledger,
      client: { post } as unknown as typeof appDependencies.ledger.client,
    },
  });
  const request = (path: string, init?: RequestInit) =>
    app.handle(new Request(`http://localhost${path}`, init));
  async function login(username: string) {
    const response = await request('/login', {
      method: 'POST',
      body: new URLSearchParams({ username }),
    });
    expect(response.status).toBe(302);
    return response.headers.get('set-cookie')?.split(';')[0] ?? '';
  }
  async function register(cookie: string, username: string, partyId: string) {
    return request('/admin/tenant-registrations', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId: username, partyId, users: [username] }),
    });
  }
  /** Posts a completion. String bodies are sent as is, and a null ID omits the command ID. */
  function complete(
    cookie: string,
    body: unknown = { renewalRequestContractId: renewalId, allocationContractId: allocationId },
    id: string | null = commandId,
  ) {
    const queryPart = id === null ? '' : `?commandId=${encodeURIComponent(id)}`;
    return request(`/licenses/${licenseId}:complete-renewal${queryPart}`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  }
  return {
    login,
    register,
    complete,
    query,
    post,
    getAllocationFactoryContext,
    getSettlementFactoryContext,
  };
}

/** Returns a license, renewal request, and allocation that match, unless overridden. */
function seededRows(overrides: { license?: object; renewal?: object; allocation?: object } = {}) {
  return {
    [licenseId]: overrides.license ?? licensePayload,
    [renewalId]: overrides.renewal ?? renewalPayload,
    [allocationId]: overrides.allocation ?? allocationPayload,
  };
}

test('completes a renewal using the reversed receipt allocation, both factories and merged disclosures', async () => {
  const { login, complete, post, getAllocationFactoryContext, getSettlementFactoryContext } =
    completionApp({ rows: seededRows() });
  const admin = await login('app-provider');
  const response = await complete(admin);

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ licenseId: 'new-license-cid' });
  expect(getAllocationFactoryContext.mock.calls).toMatchObject([
    [
      {
        settlement,
        allocation: {
          authorizer: { owner: provider },
          transferLegSides: [
            {
              side: 'ReceiverSide',
              otherside: { owner: user },
              amount: '12.3400000000',
              instrumentId: 'Amulet',
            },
          ],
        },
      },
    ],
  ]);
  expect(getSettlementFactoryContext.mock.calls).toMatchObject([
    [
      {
        settlement,
        transferLegs: [
          {
            sender: { owner: user },
            receiver: { owner: provider },
            amount: '12.3400000000',
            instrumentId: 'Amulet',
          },
        ],
        allocations: [{ allocationCid: allocationId }],
      },
    ],
  ]);
  expect(post).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({
      commands: expect.objectContaining({
        commandId,
        actAs: [provider],
        readAs: [provider],
        disclosedContracts: [disclosure('shared-disclosure'), disclosure('settlement-disclosure')],
        commands: [
          {
            ExerciseCommand: expect.objectContaining({
              contractId: renewalId,
              choice: LicenseRenewalRequest.LicenseRenewalRequest_CompleteRenewal.choiceName,
              choiceArgument: expect.objectContaining({
                allocationCid: allocationId,
                allocationFactory: 'allocation-factory-cid',
                allocationExtraArgs: receiptArgs,
                settlementFactory: 'settlement-factory-cid',
                licenseCid: licenseId,
                extraArgs: batchArgs,
              }),
            }),
          },
        ],
      }),
    }),
    undefined,
    expect.any(Object),
  );
});

test('checks provider authorization before parsing and performs no dependency calls for bad input', async () => {
  const { complete, login, register, query, post, getAllocationFactoryContext } = completionApp({
    rows: seededRows(),
  });
  expect((await complete('', '{', null)).status).toBe(401);
  const admin = await login('app-provider');
  expect((await register(admin, 'customer', user)).status).toBe(201);
  expect((await complete(await login('customer'), '{')).status).toBe(403);
  expect((await complete(admin, '{')).status).toBe(400);
  expect((await complete(admin, {})).status).toBe(400);
  expect(
    (
      await complete(
        admin,
        { renewalRequestContractId: renewalId, allocationContractId: allocationId },
        null,
      )
    ).status,
  ).toBe(400);
  expect(query).not.toHaveBeenCalled();
  expect(getAllocationFactoryContext).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

test('forbids a renewal owned by a different provider before reading related contracts', async () => {
  const { login, complete, query, post } = completionApp({
    rows: { [renewalId]: { ...renewalPayload, provider: 'other-provider::test' } },
  });
  const response = await complete(await login('app-provider'));
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ message: 'Only the provider can complete renewal' });
  expect(query).toHaveBeenCalledTimes(1);
  expect(post).not.toHaveBeenCalled();
});

test.each([
  [
    renewalId,
    'Renewal request not found. It may already have been completed or withdrawn; refresh to check.',
  ],
  [licenseId, 'License not found'],
  [allocationId, 'Allocation not found'],
] as const)('returns 404 when %s is missing', async (id, message) => {
  const { login, complete, post, getAllocationFactoryContext } = completionApp({
    rows: { ...seededRows(), [id]: undefined },
  });
  const response = await complete(await login('app-provider'));
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ message });
  expect(getAllocationFactoryContext).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

test.each([
  ['2030-12-03T15:00:00.123000Z', 409, 0],
  ['2030-12-03T15:00:00.123456Z', 200, 1],
] as const)('preserves the deadline precision at %s', async (settleBefore, status, submissions) => {
  const { login, complete, post } = completionApp({
    rows: seededRows({ renewal: { ...renewalPayload, settleBefore } }),
  });
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2030-12-03T15:00:00.123Z'));
  try {
    expect((await complete(await login('app-provider'))).status).toBe(status);
    expect(post).toHaveBeenCalledTimes(submissions);
  } finally {
    clock.mockRestore();
  }
});

test('returns 409 when Canton reaches the deadline after the HTTP preflight', async () => {
  const { login, complete, post } = completionApp({ rows: seededRows() });
  post.mockRejectedValueOnce({
    code: 'DAML_FAILURE',
    cause: 'Ledger time is at or past the settlement deadline',
    context: { error_id: 'stdlib.daml.com/deadline-exceeded' },
    errorCategory: 9,
  });
  const response = await complete(await login('app-provider'));
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ message: 'Renewal settlement deadline has passed' });
  expect(post).toHaveBeenCalledTimes(1);
});

test('returns 504 when the ledger does not answer a completion in time', async () => {
  const { login, complete, post } = completionApp({ rows: seededRows() });
  post.mockRejectedValueOnce(new DOMException('Timed out', 'TimeoutError'));
  const response = await complete(await login('app-provider'));
  expect(response.status).toBe(504);
  expect(await response.json()).toEqual({
    message: 'The action may still complete. Refresh before retrying.',
  });
});

test.each([
  {
    label: 'unrelated license',
    rows: seededRows({ license: { ...licensePayload, user: 'other::test' } }),
    rejectQueryMatch: false,
  },
  {
    label: 'wrong allocation side',
    rows: seededRows({
      allocation: {
        ...allocationPayload,
        allocation: {
          ...allocationPayload.allocation,
          transferLegSides: [
            { ...allocationPayload.allocation.transferLegSides[0], side: 'ReceiverSide' },
          ],
        },
      },
    }),
    rejectQueryMatch: false,
  },
  {
    label: 'unrelated settlement',
    rows: seededRows({
      allocation: { ...allocationPayload, settlement: { ...settlement, id: 'different-request' } },
    }),
    rejectQueryMatch: false,
  },
  {
    label: 'allocation terms rejected by the authoritative query',
    rows: seededRows(),
    rejectQueryMatch: true,
  },
])(
  'rejects the case of $label without preparing registry choices',
  async ({ rows, rejectQueryMatch: rejectMatch }) => {
    const { login, complete, getAllocationFactoryContext, post } = completionApp({
      rows,
      matchesRenewal: !rejectMatch,
    });
    const response = await complete(await login('app-provider'));
    expect(response.status).toBe(400);
    expect(getAllocationFactoryContext).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  },
);

test('sanitizes PQS failures and reports Registry or Ledger failures as server errors', async () => {
  const failedPqs = completionApp({ failQuery: true });
  expect((await failedPqs.complete(await failedPqs.login('app-provider'))).status).toBe(500);

  const failedRegistry = completionApp({ rows: seededRows() });
  failedRegistry.getAllocationFactoryContext.mockRejectedValueOnce(
    new Error('private registry diagnostic'),
  );
  const registryResponse = await failedRegistry.complete(
    await failedRegistry.login('app-provider'),
  );
  expect(registryResponse.status).toBe(500);
  expect(await registryResponse.json()).toEqual({ message: 'Internal Server Error' });
  expect(failedRegistry.post).not.toHaveBeenCalled();

  const failedLedger = completionApp({ rows: seededRows() });
  failedLedger.post.mockRejectedValueOnce({
    code: 'DAML_FAILURE',
    cause: 'private ledger diagnostic',
    context: { error_id: 'registry.example/invalid-context' },
    errorCategory: 9,
  });
  const ledgerResponse = await failedLedger.complete(await failedLedger.login('app-provider'));
  expect(ledgerResponse.status).toBe(500);
  expect(await ledgerResponse.json()).toEqual({ message: 'Internal Server Error' });
  expect(failedLedger.post).toHaveBeenCalledTimes(1);
});
