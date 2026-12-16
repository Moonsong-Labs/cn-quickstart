// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { ContractId } from '@daml/types';
import { expect, test } from 'vitest';
import type { AllocationFactory_Allocate } from '../build/generated-daml-bindings/splice-api-token-allocation-instruction-v2-1.0.0/lib/Splice/Api/Token/AllocationInstructionV2/module.js';
import {
  Allocation,
  type SettlementFactory_SettleBatch,
} from '../build/generated-daml-bindings/splice-api-token-allocation-v2-1.0.0/lib/Splice/Api/Token/AllocationV2/module.js';
import { readServiceUrl } from '../src/config/service-url.ts';
import {
  createTokenRegistry,
  mergeDisclosedContracts,
} from '../src/integrations/token-registry/client.ts';

const adminId = 'registry::namespace';
const meta = { values: {} };
const context = {
  values: { limit: { tag: 'AV_Decimal' as const, value: '123456789012345678.1234567890' } },
};
const provider = 'provider::namespace';
const receiver = { owner: provider, provider: null, id: '' };
const sender = { owner: 'user::namespace', provider: null, id: '' };
const settlement = { id: 'renewal', cid: null, executors: [provider], meta };
const transferLeg = {
  transferLegId: 'fee',
  amount: '123456789012345678.1234567890',
  instrumentId: 'Amulet',
  meta,
};
const extraArgs = { context: { values: {} }, meta };
const allocationChoice: Omit<AllocationFactory_Allocate, 'extraArgs'> = {
  settlement,
  allocation: {
    admin: adminId,
    authorizer: receiver,
    transferLegSides: [{ ...transferLeg, side: 'ReceiverSide', otherside: sender }],
    settlementDeadline: null,
    nextIterationFunding: null,
    committed: false,
    meta,
  },
  inputHoldingCids: [],
  requestedAt: '2026-01-01T00:00:00.123456Z',
  actors: [provider],
};
const settlementChoice: Omit<SettlementFactory_SettleBatch, 'extraArgs'> = {
  settlement,
  transferLegs: [{ ...transferLeg, sender, receiver }],
  allocations: [
    {
      allocationCid: ContractId(Allocation).decoder.runWithException('wallet-allocation'),
      extraTransferLegSides: [],
      nextIterationFunding: null,
    },
  ],
  actors: [provider],
};
const sharedDisclosure = {
  templateId: 'package:Module:Rules',
  contractId: 'shared',
  createdEventBlob: 'YWJj',
  synchronizerId: 'sync::namespace',
};
const settlementDisclosure = {
  templateId: 'package:Module:Settlement',
  contractId: 'settlement',
  createdEventBlob: 'ZGU=',
  synchronizerId: 'sync::namespace',
};

/** Captures registry requests and responds with fixtures without opening network connections. */
function mockRegistry(handle: (request: Request) => Response | Promise<Response>) {
  return createTokenRegistry(
    { TOKEN_REGISTRY_URL: 'https://example.test/scan' },
    async (url, init) => handle(new Request(url.href, init)),
  );
}

test('Validates and normalizes the registry endpoint without losing its path prefix', () => {
  expect(
    readServiceUrl('TOKEN_REGISTRY', { TOKEN_REGISTRY_URL: ' https://example.test/scan/// ' }).href,
  ).toBe('https://example.test/scan/');
  const TOKEN_REGISTRY_URL = 'http://splice:5012';
  expect(
    readServiceUrl('TOKEN_REGISTRY', { TOKEN_REGISTRY_URL, TOKEN_REGISTRY_ALLOW_HTTP: 'true' })
      .href,
  ).toBe('http://splice:5012/');
  for (const TOKEN_REGISTRY_ALLOW_HTTP of [undefined, 'false']) {
    expect(() =>
      readServiceUrl('TOKEN_REGISTRY', { TOKEN_REGISTRY_URL, TOKEN_REGISTRY_ALLOW_HTTP }),
    ).toThrow('TOKEN_REGISTRY_URL must use HTTPS, or HTTP with TOKEN_REGISTRY_ALLOW_HTTP=true');
  }
  expect(() =>
    readServiceUrl('TOKEN_REGISTRY', { TOKEN_REGISTRY_URL, TOKEN_REGISTRY_ALLOW_HTTP: 'yes' }),
  ).toThrow('TOKEN_REGISTRY_ALLOW_HTTP must be true or false');
  expect(() => readServiceUrl('TOKEN_REGISTRY', {})).toThrow('TOKEN_REGISTRY_URL is required');
  for (const endpoint of [
    '/scan',
    'ftp://example.test',
    'https://user:secret@example.test',
    'https://example.test/?',
    'https://example.test/#',
  ]) {
    expect(() => readServiceUrl('TOKEN_REGISTRY', { TOKEN_REGISTRY_URL: endpoint })).toThrow(
      'TOKEN_REGISTRY_URL',
    );
  }
});

test('Retrieves the admin without sending credentials and preserves the proxy prefix', async () => {
  const registry = mockRegistry((request) => {
    expect(request.headers.get('accept')).toBe('application/json');
    expect(request.headers.has('authorization')).toBe(false);
    expect(request.url).toBe('https://example.test/scan/registry/metadata/v1/info');
    expect(request.method).toBe('GET');
    expect(request.body).toBeNull();
    return Response.json({ adminId });
  });

  expect(await registry.getRegistryAdminId()).toBe(adminId);
});

test('Converts the allocation factory context and drops debug disclosure fields', async () => {
  const registry = mockRegistry(async (request) => {
    expect(new URL(request.url).pathname).toBe(
      '/scan/registry/allocation-instruction/v2/allocation-factory',
    );
    expect(request.method).toBe('POST');
    expect(request.headers.get('content-type')).toBe('application/json');
    expect(await request.json()).toEqual({
      choiceArguments: { ...allocationChoice, extraArgs },
      excludeDebugFields: true,
    });
    return Response.json({
      factoryId: 'allocation-factory',
      choiceContext: {
        choiceContextData: context,
        disclosedContracts: [{ ...sharedDisclosure, debugPayload: { ignored: true } }],
      },
    });
  });
  const allocation = await registry.getAllocationFactoryContext(allocationChoice);
  expect(String(allocation.factoryId)).toBe('allocation-factory');
  expect(allocation.extraArgs).toEqual({ context, meta });
  expect(allocation.disclosedContracts).toEqual([sharedDisclosure]);
});

test('Sends the actual wallet allocation reference and accepts an empty settlement context', async () => {
  const registry = mockRegistry(async (request) => {
    expect(new URL(request.url).pathname).toBe('/scan/registry/allocation/v2/settlement-factory');
    expect(await request.json()).toEqual({
      choiceArguments: { ...settlementChoice, extraArgs },
      excludeDebugFields: true,
    });
    return Response.json({
      factoryId: 'settlement-factory',
      choiceContext: { choiceContextData: {}, disclosedContracts: [] },
    });
  });
  const batch = await registry.getSettlementFactoryContext(settlementChoice);
  expect(String(batch.factoryId)).toBe('settlement-factory');
  expect(batch.extraArgs).toEqual(extraArgs);
  expect(batch.disclosedContracts).toEqual([]);
});

test('Merges identical disclosures by contract ID across factories', () => {
  expect(
    mergeDisclosedContracts([sharedDisclosure], [settlementDisclosure, { ...sharedDisclosure }]),
  ).toEqual([sharedDisclosure, settlementDisclosure]);
});

test('Keeps one disclosure when the same blob is sent with and without padding', () => {
  expect(
    mergeDisclosedContracts(
      [settlementDisclosure],
      [{ ...settlementDisclosure, createdEventBlob: 'ZGU' }],
    ),
  ).toEqual([settlementDisclosure]);
});

test.each([
  { synchronizerId: 'other::namespace' },
  { createdEventBlob: 'YXNk' },
  { templateId: 'package:Module:Other' },
])('Rejects contradictory duplicate disclosures: %j', (difference) => {
  expect(() =>
    mergeDisclosedContracts([sharedDisclosure], [{ ...sharedDisclosure, ...difference }]),
  ).toThrow('conflicting disclosures');
});

test.each([307, 404, 409, 503])(
  'Reports factory HTTP %i without following redirects or exposing the response body',
  async (status) => {
    const registry = mockRegistry((request) => {
      expect(request.redirect).toBe('manual');
      return new Response('internal registry details', {
        status,
        headers: { Location: 'https://other.example.test/' },
      });
    });
    await expect(registry.getSettlementFactoryContext(settlementChoice)).rejects.toMatchObject({
      message: `Token Registry registry/allocation/v2/settlement-factory returned HTTP ${status}`,
    });
  },
);

test('Rejects malformed JSON in a successful factory response', async () => {
  const registry = mockRegistry(() => new Response('{"factoryId":'));
  await expect(registry.getAllocationFactoryContext(allocationChoice)).rejects.toMatchObject({
    message:
      'Invalid Token Registry response from registry/allocation-instruction/v2/allocation-factory',
    cause: expect.any(SyntaxError),
  });
});

test('Reports a transport failure with the original cause', async () => {
  const cause = new Error('Network unavailable');
  const registry = mockRegistry(() => {
    throw cause;
  });
  await expect(registry.getRegistryAdminId()).rejects.toMatchObject({
    message: 'Token Registry registry/metadata/v1/info request failed',
    cause,
  });
});

test('Rejects registry metadata with no admin ID', async () => {
  const registry = mockRegistry(() => Response.json({ supportedApis: [] }));
  await expect(registry.getRegistryAdminId()).rejects.toThrow(
    'Invalid Token Registry response from registry/metadata/v1/info',
  );
});

const validChoiceContext = { choiceContextData: { values: {} }, disclosedContracts: [] };
test.each([
  ['blank factory ID', { factoryId: ' ' }],
  ['missing choice context', { choiceContext: undefined }],
  [
    'unknown context tag',
    {
      choiceContext: {
        ...validChoiceContext,
        choiceContextData: { values: { invalid: { tag: 'Unknown', value: '1' } } },
      },
    },
  ],
  ...(
    [
      ['missing synchronizer', { synchronizerId: undefined }],
      ['empty contract ID', { contractId: '' }],
      ['invalid template ID', { templateId: 'package:Module' }],
      ['invalid Base64 characters', { createdEventBlob: 'a*bc' }],
      ['invalid Base64 padding', { createdEventBlob: 'YWJ==' }],
    ] as const
  ).map(
    ([label, invalidFields]) =>
      [
        label,
        {
          choiceContext: {
            ...validChoiceContext,
            disclosedContracts: [{ ...sharedDisclosure, ...invalidFields }],
          },
        },
      ] as const,
  ),
] as const)('Rejects a malformed factory response with %s', async (_label, invalidFields) => {
  const registry = mockRegistry(() =>
    Response.json({
      factoryId: 'factory',
      choiceContext: validChoiceContext,
      ...invalidFields,
    }),
  );
  await expect(registry.getSettlementFactoryContext(settlementChoice)).rejects.toThrow(
    'Invalid Token Registry response from registry/allocation/v2/settlement-factory',
  );
});
