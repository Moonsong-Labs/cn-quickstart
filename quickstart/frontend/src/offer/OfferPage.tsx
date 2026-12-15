// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import * as sdk from '@canton-network/dapp-sdk';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { Badge } from '../components/Badge';
import { Button } from '../components/Button';
import { DescriptionItem, DescriptionList } from '../components/DescriptionList';
import { Page, PageBody } from '../components/Page';
import { Table, Td, Th } from '../components/Table';
import { useToast } from '../stores/toastStore';
import { generateCommandId } from '../utils/commandId';
import { formatDateTime, partyHint } from '../utils/format';
import { formatUnits, totalUnits } from './amount';
import { describeError } from './describeError';
import type { OfferTerms, PublishedOffer } from './offer';
import { buyLicense, renewLicense } from './purchase';
import { useWalletParty } from './useWalletParty';
import { isOnSynchronizer, type License, readHoldings, readLicenses, type Wallet } from './wallet';

const wallet: Wallet = sdk;
const MICROSECONDS_PER_DAY = 86_400_000_000;

interface Account {
  isOnOfferNetwork: boolean;
  balance: string;
  licenses: License[];
}

/** Sells one offer. It talks to the user's wallet and the token registry, and to no other service. */
export function OfferPage({ offer }: { offer: PublishedOffer }) {
  const { terms } = offer;
  const { party, connect, disconnect } = useWalletParty();
  const { displayError, displaySuccess } = useToast();
  const [account, setAccount] = useState<Account>();
  const [accountError, setAccountError] = useState<string>();
  const [pending, setPending] = useState<string>();
  const [purchaseId, setPurchaseId] = useState(generateCommandId);

  const loadAccount = useCallback(
    async (owner: string) => {
      const next = await readAccount(offer, owner);
      setAccount(next);
      setAccountError(undefined);
      // A wallet can finish a purchase after this page stopped waiting for it.
      setPurchaseId((id) =>
        next.licenses.some((license) => license.uuid === id) ? generateCommandId() : id,
      );
    },
    [offer],
  );

  useEffect(() => {
    setAccount(undefined);
    setAccountError(undefined);
    if (party) loadAccount(party).catch((error) => setAccountError(describeError(error)));
  }, [party, loadAccount]);

  async function run(action: string, work: () => Promise<unknown>) {
    setPending(action);
    try {
      await work();
    } catch (error) {
      displayError(describeError(error));
    } finally {
      setPending(undefined);
    }
  }

  async function pay(action: string, owner: string, payment: Promise<void>, done: string) {
    await run(action, async () => {
      try {
        await payment;
        displaySuccess(done);
      } finally {
        await loadAccount(owner);
      }
    });
  }

  const isPaying = pending === 'buy' || account?.licenses.some((it) => it.contractId === pending);

  return (
    <Page
      title={`License: ${terms.params.meta.values.plan}`}
      subtitle={`Sold by ${partyHint(terms.provider)}`}
    >
      <PageBody>
        <div className="grid max-w-5xl grid-cols-1 gap-10">
          <Section title="Offer">
            <DescriptionList>
              <DescriptionItem term="Price">{formatPrice(terms)}</DescriptionItem>
              <DescriptionItem term="Duration">
                {formatDays(terms)} for each payment
              </DescriptionItem>
              <DescriptionItem
                term="Provider"
                code
              >
                {terms.provider}
              </DescriptionItem>
            </DescriptionList>
          </Section>

          {!party && (
            <Section title="Your wallet">
              <p className="mb-4 max-w-prose text-muted-foreground">
                Connect a Canton wallet to buy this license. You approve each payment in the wallet.
              </p>
              <Button
                variant="primary"
                size="lg"
                disabled={pending !== undefined}
                onClick={() => run('connect', connect)}
              >
                {pending === 'connect' ? 'Connecting…' : 'Connect wallet'}
              </Button>
            </Section>
          )}

          {party && (
            <Section title="Your wallet">
              <DescriptionList>
                <DescriptionItem
                  term="Party"
                  code
                >
                  {party}
                </DescriptionItem>
                <DescriptionItem term="Balance">
                  {account && `${account.balance} ${terms.feeInstrumentId.id}`}
                  {!account && (accountError ? 'Not available' : 'Loading…')}
                </DescriptionItem>
              </DescriptionList>
              <div className="mt-6 flex flex-wrap items-center gap-3">
                <Button
                  variant="primary"
                  size="lg"
                  disabled={pending !== undefined || !account?.isOnOfferNetwork}
                  onClick={() =>
                    pay(
                      'buy',
                      party,
                      buyLicense(wallet, offer, party, purchaseId),
                      'You bought a license.',
                    )
                  }
                >
                  Buy for {formatPrice(terms)}
                </Button>
                <Button
                  size="lg"
                  disabled={pending !== undefined}
                  onClick={() => run('disconnect', disconnect)}
                >
                  Disconnect
                </Button>
              </div>
              <p
                role="status"
                className="mt-4 min-h-6 text-muted-foreground"
              >
                {accountError}
                {isPaying && 'Approve the payment in your wallet.'}
                {account?.isOnOfferNetwork === false &&
                  'Your wallet is on a different network from this offer. Change the network in the wallet.'}
              </p>
            </Section>
          )}

          {party && account && account.licenses.length > 0 && (
            <Section title="Your licenses">
              <Table>
                <thead>
                  <tr>
                    <Th>License</Th>
                    <Th>Status</Th>
                    <Th>Expires</Th>
                    <Th>
                      <span className="sr-only">Actions</span>
                    </Th>
                  </tr>
                </thead>
                <tbody>
                  {account.licenses.map(({ contractId, uuid, expiresAt }) => (
                    <tr key={contractId}>
                      <Td>
                        <span className="font-mono">{uuid.slice(0, 8)}</span>
                      </Td>
                      <Td>
                        <LicenseStatus expiresAt={expiresAt} />
                      </Td>
                      <Td overflow="nowrap">{formatDateTime(expiresAt)}</Td>
                      <Td overflow="nowrap">
                        <Button
                          disabled={pending !== undefined || !account.isOnOfferNetwork}
                          onClick={() =>
                            pay(
                              contractId,
                              party,
                              renewLicense(wallet, offer, party, contractId),
                              `You renewed the license for ${formatDays(terms)}.`,
                            )
                          }
                        >
                          Renew for {formatPrice(terms)}
                        </Button>
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </Section>
          )}
        </div>
      </PageBody>
    </Page>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="mb-4 text-xl font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function LicenseStatus({ expiresAt }: { expiresAt: string }) {
  return new Date(expiresAt) > new Date() ? (
    <Badge tone="success">Active</Badge>
  ) : (
    <Badge tone="warning">Expired</Badge>
  );
}

async function readAccount(offer: PublishedOffer, party: string): Promise<Account> {
  const { terms, disclosure } = offer;
  const [isOnOfferNetwork, holdings, licenses] = await Promise.all([
    isOnSynchronizer(wallet, party, disclosure.synchronizerId),
    readHoldings(wallet, party, terms.feeInstrumentId),
    readLicenses(wallet, party, terms),
  ]);
  return {
    isOnOfferNetwork,
    balance: formatUnits(totalUnits(holdings.map((holding) => holding.amount))),
    licenses,
  };
}

function formatPrice({ fee, feeInstrumentId }: OfferTerms): string {
  return `${formatUnits(totalUnits([fee]))} ${feeInstrumentId.id}`;
}

function formatDays({ licenseDuration }: OfferTerms): string {
  const days = Number(licenseDuration.microseconds) / MICROSECONDS_PER_DAY;
  return `${days} ${days === 1 ? 'day' : 'days'}`;
}
