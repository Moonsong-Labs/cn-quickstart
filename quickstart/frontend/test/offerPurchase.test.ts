// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { afterEach, expect, test, vi } from 'vitest';
import { selectHoldings } from '../src/offer/amount';
import type { PublishedOffer } from '../src/offer/offer';
import { buyLicense } from '../src/offer/purchase';
import { readLicenses, type Wallet } from '../src/offer/wallet';

const USER = 'user::1';
const SYNCHRONIZER = 'global::1';

const offer: PublishedOffer = {
  registryUrl: 'http://registry.test',
  terms: {
    provider: 'provider::1',
    params: { meta: { values: { plan: 'basic' } } },
    fee: '0.3',
    feeInstrumentId: { admin: 'dso::1', id: 'Amulet' },
    licenseDuration: { microseconds: '1' },
    allocationFactory: 'factory',
    settlementFactory: 'factory',
  },
  disclosure: { templateId: 't', contractId: 'offer', createdEventBlob: 'b' },
};

/** A wallet whose ledger holds these contracts. It records what it is asked to submit. */
function walletWith(createdEvents: unknown[]) {
  const prepareExecuteAndWait = vi.fn();
  const ledgerApi = async ({ resource }: { resource: string }) => {
    if (resource === '/v2/state/ledger-end') return { offset: 1 };
    if (resource === '/v2/state/connected-synchronizers') {
      return { connectedSynchronizers: [{ synchronizerId: SYNCHRONIZER }] };
    }
    return createdEvents.map((createdEvent) => ({
      contractEntry: { JsActiveContract: { createdEvent } },
    }));
  };
  const wallet = { ledgerApi, prepareExecuteAndWait } as unknown as Wallet;
  return { wallet, prepareExecuteAndWait };
}

function holding(contractId: string, amount: string, lock: unknown = null) {
  const { feeInstrumentId: instrumentId } = offer.terms;
  return {
    contractId,
    interfaceViews: [{ viewValue: { account: { owner: USER }, instrumentId, amount, lock } }],
  };
}

function registryReturns(factoryId: string, synchronizerId = SYNCHRONIZER) {
  const choiceContext = { choiceContextData: {}, disclosedContracts: [{ synchronizerId }] };
  vi.stubGlobal('fetch', async () => Response.json({ factoryId, choiceContext }));
}

afterEach(() => vi.unstubAllGlobals());

test('adds holdings exactly, so 0.1 and 0.2 pay a fee of 0.3', () => {
  const holdings = [
    { contractId: 'a', amount: '0.1000000000' },
    { contractId: 'b', amount: '0.2000000000' },
  ];
  expect(selectHoldings(holdings, '0.3')?.map((it) => it.contractId)).toEqual(['b', 'a']);
  expect(selectHoldings(holdings, '0.3000000001')).toBeUndefined();
});

test('does not count locked holdings as balance', async () => {
  registryReturns('factory');
  const { wallet, prepareExecuteAndWait } = walletWith([holding('locked', '5.0', { holders: [] })]);
  await expect(buyLicense(wallet, offer, USER, 'uuid')).rejects.toThrow('balance is too low');
  expect(prepareExecuteAndWait).not.toHaveBeenCalled();
});

test('does not ask the wallet when the registry replaced the factory in the offer', async () => {
  registryReturns('another-factory');
  const { wallet, prepareExecuteAndWait } = walletWith([holding('a', '5.0')]);
  await expect(buyLicense(wallet, offer, USER, 'uuid')).rejects.toThrow('out of date');
  expect(prepareExecuteAndWait).not.toHaveBeenCalled();
});

test('does not ask the wallet when its node is on another network', async () => {
  registryReturns('factory', 'other::1');
  const { wallet, prepareExecuteAndWait } = walletWith([holding('a', '5.0')]);
  await expect(buyLicense(wallet, offer, USER, 'uuid')).rejects.toThrow('different network');
  expect(prepareExecuteAndWait).not.toHaveBeenCalled();
});

test('lists only the licenses that this offer can renew', async () => {
  const license = (contractId: string, provider: string, user: string, plan: string) => ({
    contractId,
    createArgument: { provider, user, params: { meta: { values: { plan } } } },
  });
  const { wallet } = walletWith([
    license('same', 'provider::1', USER, 'basic'),
    license('other-plan', 'provider::1', USER, 'premium'),
    license('other-provider', 'provider::2', USER, 'basic'),
    license('other-user', 'provider::1', 'user::2', 'basic'),
  ]);
  const licenses = await readLicenses(wallet, USER, offer.terms);
  expect(licenses.map((it) => it.contractId)).toEqual(['same']);
});
