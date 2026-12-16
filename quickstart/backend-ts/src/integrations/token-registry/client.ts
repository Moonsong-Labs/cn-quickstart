// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { Buffer } from 'node:buffer';
import type { LedgerCommonSchemas } from '@canton-network/core-ledger-client-types';
import { ContractId } from '@daml/types';
import {
  array,
  constant,
  type Decoder,
  object,
  oneOf,
  string,
} from '@mojotech/json-type-validation';
import {
  AllocationFactory,
  AllocationFactory_Allocate,
} from '../../../build/generated-daml-bindings/splice-api-token-allocation-instruction-v2-1.0.0/lib/Splice/Api/Token/AllocationInstructionV2/module.js';
import {
  SettlementFactory,
  SettlementFactory_SettleBatch,
} from '../../../build/generated-daml-bindings/splice-api-token-allocation-v2-1.0.0/lib/Splice/Api/Token/AllocationV2/module.js';
import {
  ChoiceContext,
  type ExtraArgs,
} from '../../../build/generated-daml-bindings/splice-api-token-metadata-v1-1.0.0/lib/Splice/Api/Token/MetadataV1/module.js';
import { readServiceUrl } from '../../config/service-url.ts';
import { TokenRegistryError } from './error.ts';

/** The Registry supplies these identifiers even though the Ledger API makes them optional. */
type Disclosure = Required<
  Pick<
    LedgerCommonSchemas['DisclosedContract'],
    'templateId' | 'contractId' | 'createdEventBlob' | 'synchronizerId'
  >
>;

/** Accepts strings with at least one non-whitespace character, without trimming them. */
const nonblank = string().where((value) => value.trim().length > 0, 'Expected a nonblank string');
/** Decodes a disclosed contract. Rejects malformed template IDs and event blobs that are not Base64. */
const disclosure = object({
  templateId: nonblank.where(
    (value) => /^[^\s:]+:[^\s:]+:[^\s:]+$/.test(value),
    'Expected a three-part template identifier',
  ),
  contractId: nonblank,
  createdEventBlob: nonblank.where(
    (value) => /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}(?:==)?|[A-Za-z0-9+/]{3}=?)?$/.test(value),
    'Expected a Base64 created event blob',
  ),
  synchronizerId: nonblank,
});

/** Decodes a factory response. An empty `{}` choice context counts as one with no values. */
const factoryContext = object({
  factoryId: nonblank,
  choiceContext: object({
    choiceContextData: oneOf(
      ChoiceContext.decoder,
      constant({}).map(() => ({ values: {} })),
    ),
    disclosedContracts: array(disclosure),
  }),
});

/** Provides the factory contract and the data needed to exercise its choice on the ledger. */
interface FactoryContext<T> {
  factoryId: T;
  extraArgs: ExtraArgs;
  disclosedContracts: Disclosure[];
}

/** Merges identical disclosures and rejects conflicting responses for the same contract. */
export function mergeDisclosedContracts(...groups: ReadonlyArray<Disclosure>[]): Disclosure[] {
  const contracts = new Map<string, Disclosure>();
  for (const group of groups) {
    for (const contract of group) {
      const existing = contracts.get(contract.contractId);
      if (!existing) {
        contracts.set(contract.contractId, contract);
      } else if (
        existing.templateId !== contract.templateId ||
        existing.synchronizerId !== contract.synchronizerId ||
        (existing.createdEventBlob !== contract.createdEventBlob &&
          !Buffer.from(existing.createdEventBlob, 'base64').equals(
            Buffer.from(contract.createdEventBlob, 'base64'),
          ))
      ) {
        throw new TokenRegistryError(
          'Token Registry returned conflicting disclosures for the same contract',
        );
      }
    }
  }
  return [...contracts.values()];
}

/** Creates the unauthenticated Token Registry client used to prepare ledger choices. */
export function createTokenRegistry(
  env: NodeJS.ProcessEnv = process.env,
  fetchRequest: (url: URL, init: RequestInit) => Promise<Response> = fetch,
) {
  const baseUrl = readServiceUrl('TOKEN_REGISTRY', env);
  /** Sent on factory lookups. The response supplies the real context for the exercise. */
  const emptyExtraArgs: ExtraArgs = { context: { values: {} }, meta: { values: {} } };

  /** Sends one registry request and decodes the successful JSON response. */
  async function request<T>(path: string, decoder: Decoder<T>, choiceArguments?: unknown) {
    const headers = new Headers({ Accept: 'application/json' });
    if (choiceArguments !== undefined) headers.set('Content-Type', 'application/json');

    const response = await fetchRequest(new URL(path, baseUrl), {
      method: choiceArguments === undefined ? 'GET' : 'POST',
      headers,
      body:
        choiceArguments === undefined
          ? undefined
          : JSON.stringify({ choiceArguments, excludeDebugFields: true }),
      redirect: 'manual',
      signal: AbortSignal.timeout(30_000),
    }).catch((cause: unknown) => {
      throw new TokenRegistryError(`Token Registry ${path} request failed`, { cause });
    });

    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      throw new TokenRegistryError(`Token Registry ${path} returned HTTP ${response.status}`);
    }

    try {
      return decoder.runWithException(await response.json());
    } catch (cause) {
      throw new TokenRegistryError(`Invalid Token Registry response from ${path}`, { cause });
    }
  }

  /** Decodes factory metadata and builds the ExtraArgs used by the generated choice binding. */
  async function getFactoryContext<T>(
    path: string,
    choiceArguments: unknown,
    factoryId: Decoder<T>,
  ): Promise<FactoryContext<T>> {
    const result = await request(path, factoryContext, choiceArguments);
    return {
      factoryId: factoryId.runWithException(result.factoryId),
      extraArgs: { context: result.choiceContext.choiceContextData, meta: { values: {} } },
      disclosedContracts: result.choiceContext.disclosedContracts,
    };
  }

  return {
    /** Resolves the party that administers instruments in this registry. */
    async getRegistryAdminId() {
      const { adminId } = await request('registry/metadata/v1/info', object({ adminId: nonblank }));
      return adminId;
    },
    /** Resolves the factory and context for creating an allocation. */
    getAllocationFactoryContext(choice: Omit<AllocationFactory_Allocate, 'extraArgs'>) {
      return getFactoryContext(
        'registry/allocation-instruction/v2/allocation-factory',
        AllocationFactory_Allocate.encode({ ...choice, extraArgs: emptyExtraArgs }),
        ContractId(AllocationFactory).decoder,
      );
    },
    /** Resolves the factory and context for settling a batch of allocations. */
    getSettlementFactoryContext(choice: Omit<SettlementFactory_SettleBatch, 'extraArgs'>) {
      return getFactoryContext(
        'registry/allocation/v2/settlement-factory',
        SettlementFactory_SettleBatch.encode({ ...choice, extraArgs: emptyExtraArgs }),
        ContractId(SettlementFactory).decoder,
      );
    },
  };
}
