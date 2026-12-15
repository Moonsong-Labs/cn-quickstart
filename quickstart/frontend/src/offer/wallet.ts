// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import type { PrepareExecuteParams } from '@canton-network/dapp-sdk';
import { type InstrumentId, LICENSE_TEMPLATE, type OfferTerms } from './offer.ts';

const HOLDING_INTERFACE = '#splice-api-token-holding-v2:Splice.Api.Token.HoldingV2:Holding';

interface LedgerRequest {
  requestMethod: 'get' | 'post';
  resource: string;
  body?: Record<string, unknown>;
  query?: Record<string, unknown>;
}

/** The CIP-0103 methods this page needs. The dApp SDK implements them for every wallet. */
export interface Wallet {
  ledgerApi(request: LedgerRequest): Promise<unknown>;
  prepareExecuteAndWait(request: PrepareExecuteParams): Promise<unknown>;
}

export interface Holding {
  contractId: string;
  amount: string;
}

export interface License {
  contractId: string;
  uuid: string;
  expiresAt: string;
}

interface HoldingView {
  account: { owner: string | null };
  instrumentId: InstrumentId;
  amount: string;
  lock: unknown;
}

interface LicenseArguments {
  provider: string;
  params: OfferTerms['params'];
  uuid: string;
  expiresAt: string;
}

interface CreatedEvent {
  contractId: string;
  createArgument: unknown;
  interfaceViews?: { viewValue?: unknown }[];
}

/** Returns the party's unlocked holdings of the instrument. */
export async function readHoldings(
  wallet: Wallet,
  party: string,
  { admin, id }: InstrumentId,
): Promise<Holding[]> {
  const events = await readActiveContracts(wallet, party, {
    InterfaceFilter: { value: { interfaceId: HOLDING_INTERFACE, includeInterfaceView: true } },
  });
  return events.flatMap(({ contractId, interfaceViews }) => {
    const view = interfaceViews?.[0]?.viewValue as HoldingView | undefined;
    const isSpendable =
      view?.account.owner === party &&
      view.lock === null &&
      view.instrumentId.admin === admin &&
      view.instrumentId.id === id;
    return isSpendable ? [{ contractId, amount: view.amount }] : [];
  });
}

/** Returns the party's licenses that this offer can renew, the next to expire first. */
export async function readLicenses(
  wallet: Wallet,
  party: string,
  terms: OfferTerms,
): Promise<License[]> {
  const events = await readActiveContracts(wallet, party, {
    TemplateFilter: { value: { templateId: LICENSE_TEMPLATE } },
  });
  return events
    .flatMap(({ contractId, createArgument }) => {
      const { provider, params, uuid, expiresAt } = createArgument as LicenseArguments;
      const isRenewable = provider === terms.provider && hasSameParams(params, terms.params);
      return isRenewable ? [{ contractId, uuid, expiresAt }] : [];
    })
    .sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt));
}

/** Tells whether the party's node is on the synchronizer that holds the offer. */
export async function isOnSynchronizer(
  wallet: Wallet,
  party: string,
  synchronizerId: string,
): Promise<boolean> {
  const { connectedSynchronizers } = (await wallet.ledgerApi({
    requestMethod: 'get',
    resource: '/v2/state/connected-synchronizers',
    query: { party },
  })) as { connectedSynchronizers?: { synchronizerId: string }[] };
  return (connectedSynchronizers ?? []).some((it) => it.synchronizerId === synchronizerId);
}

function hasSameParams(a: OfferTerms['params'], b: OfferTerms['params']): boolean {
  const left = Object.entries(a.meta.values);
  return (
    left.length === Object.keys(b.meta.values).length &&
    left.every(([key, value]) => b.meta.values[key] === value)
  );
}

async function readActiveContracts(
  wallet: Wallet,
  party: string,
  identifierFilter: Record<string, unknown>,
): Promise<CreatedEvent[]> {
  const { offset } = (await wallet.ledgerApi({
    requestMethod: 'get',
    resource: '/v2/state/ledger-end',
  })) as { offset: number };
  const entries = (await wallet.ledgerApi({
    requestMethod: 'post',
    resource: '/v2/state/active-contracts',
    body: {
      activeAtOffset: offset,
      eventFormat: {
        filtersByParty: { [party]: { cumulative: [{ identifierFilter }] } },
        verbose: false,
      },
    },
  })) as { contractEntry: { JsActiveContract?: { createdEvent: CreatedEvent } } }[];
  return entries.flatMap(({ contractEntry }) => contractEntry.JsActiveContract?.createdEvent ?? []);
}
