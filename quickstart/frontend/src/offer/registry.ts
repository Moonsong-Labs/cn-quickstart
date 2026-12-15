// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import type { Disclosure, InstrumentId } from './offer.ts';

/** What the token registry supplies for one payment. */
export interface PaymentContext {
  allocationFactory: string;
  choiceContext: unknown;
  disclosedContracts: Disclosure[];
}

interface Payment {
  payer: string;
  payee: string;
  amount: string;
  instrumentId: InstrumentId;
  requestedAt: string;
}

interface FactoryResponse {
  factoryId: string;
  choiceContext: { choiceContextData: unknown; disclosedContracts: Disclosure[] };
}

const NO_METADATA = { values: {} };

/** Returns the party that administers the registry's instruments. */
export async function fetchRegistryAdmin(registryUrl: string): Promise<string> {
  const { adminId } = await request<{ adminId: string }>(registryUrl, 'registry/metadata/v1/info');
  return adminId;
}

/** Returns the registry's current allocation factory and the contracts needed to exercise it. */
export async function fetchPaymentContext(
  registryUrl: string,
  { payer, payee, amount, instrumentId, requestedAt }: Payment,
): Promise<PaymentContext> {
  const choiceArguments = {
    actors: [payer],
    settlement: { executors: [payee], id: 'license-fee', cid: null, meta: NO_METADATA },
    allocation: {
      admin: instrumentId.admin,
      authorizer: basicAccount(payer),
      transferLegSides: [
        {
          transferLegId: 'licenseFeePayment',
          side: 'SenderSide',
          otherside: basicAccount(payee),
          amount,
          instrumentId: instrumentId.id,
          meta: NO_METADATA,
        },
      ],
      settlementDeadline: null,
      nextIterationFunding: null,
      committed: false,
      meta: NO_METADATA,
    },
    requestedAt,
    inputHoldingCids: [],
    extraArgs: { context: { values: {} }, meta: NO_METADATA },
  };
  const { factoryId, choiceContext } = await request<FactoryResponse>(
    registryUrl,
    'registry/allocation-instruction/v2/allocation-factory',
    { choiceArguments, excludeDebugFields: true },
  );
  return {
    allocationFactory: factoryId,
    choiceContext: choiceContext.choiceContextData,
    disclosedContracts: choiceContext.disclosedContracts,
  };
}

function basicAccount(owner: string) {
  return { owner, provider: null, id: '' };
}

async function request<T>(registryUrl: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(new URL(path, registryUrl), {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`The token registry returned HTTP ${response.status}`);
  return (await response.json()) as T;
}
