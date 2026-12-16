// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { selectHoldings } from './amount.ts';
import { OFFER_TEMPLATE, type PublishedOffer } from './offer.ts';
import { fetchPaymentContext } from './registry.ts';
import { isOnSynchronizer, readHoldings, type Wallet } from './wallet.ts';

/** The ledger rejects a start in the future, so this allows for a browser clock that runs ahead. */
const CLOCK_MARGIN_MS = 60_000;

/** A reason to stop before the wallet is asked, in words for the user. */
export class PurchaseError extends Error {}

/**
 * Buys a license. Keep the same `uuid` for a retry: the ledger then rejects a second payment when
 * the first attempt did succeed.
 */
export function buyLicense(wallet: Wallet, offer: PublishedOffer, user: string, uuid: string) {
  return payOffer(wallet, offer, user, 'LicenseOffer_Buy', { uuid });
}

/** Renews a license. A retry is safe, because a renewal archives `licenseCid`. */
export function renewLicense(
  wallet: Wallet,
  offer: PublishedOffer,
  user: string,
  licenseCid: string,
) {
  return payOffer(wallet, offer, user, 'LicenseOffer_Renew', { licenseCid });
}

async function payOffer(
  wallet: Wallet,
  { registryUrl, terms, disclosure }: PublishedOffer,
  user: string,
  choice: string,
  choiceFields: Record<string, string>,
): Promise<void> {
  const requestedAt = new Date(Date.now() - CLOCK_MARGIN_MS).toISOString();
  const [holdings, context] = await Promise.all([
    readHoldings(wallet, user, terms.feeInstrumentId),
    fetchPaymentContext(registryUrl, {
      payer: user,
      payee: terms.provider,
      amount: terms.fee,
      instrumentId: terms.feeInstrumentId,
      requestedAt,
    }),
  ]);
  const [{ synchronizerId }] = context.disclosedContracts;
  if (!(await isOnSynchronizer(wallet, user, synchronizerId))) {
    throw new PurchaseError(
      'Your wallet is on a different network from this offer. Change the network in the wallet.',
    );
  }
  if (context.allocationFactory !== terms.allocationFactory) {
    throw new PurchaseError('This offer is out of date. The provider must publish a new one.');
  }
  const inputs = selectHoldings(holdings, terms.fee);
  if (!inputs) throw new PurchaseError('Your balance is too low to pay the fee.');

  // Amulet uses one context for both choices. Another registry can need a separate lookup.
  const extraArgs = { context: context.choiceContext, meta: { values: {} } };
  await wallet.prepareExecuteAndWait({
    actAs: [user],
    commands: [
      {
        ExerciseCommand: {
          templateId: OFFER_TEMPLATE,
          contractId: disclosure.contractId,
          choice,
          choiceArgument: {
            user,
            requestedAt,
            payment: {
              inputHoldingCids: inputs.map((it) => it.contractId),
              allocationExtraArgs: extraArgs,
              settlementExtraArgs: extraArgs,
            },
            ...choiceFields,
          },
        },
      },
    ],
    disclosedContracts: [{ ...disclosure, synchronizerId }, ...context.disclosedContracts],
  });
}
