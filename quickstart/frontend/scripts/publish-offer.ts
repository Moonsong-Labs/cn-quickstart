// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

/**
 * Creates a LicenseOffer as the provider and writes `offer.json` for the offer page.
 *
 *   node scripts/publish-offer.ts --plan basic --fee 100 --days 30
 *
 * PROVIDER_LEDGER_URL, PROVIDER_TOKEN and REGISTRY_URL select the network. The defaults fit a
 * LocalNet with shared-secret authentication.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { type Disclosure, OFFER_TEMPLATE, type OfferTerms } from '../src/offer/offer.ts';
import { fetchPaymentContext, fetchRegistryAdmin } from '../src/offer/registry.ts';

const MICROSECONDS_PER_DAY = 86_400_000_000;

const { values: options } = parseArgs({
  options: {
    plan: { type: 'string', default: 'basic' },
    fee: { type: 'string', default: '100' },
    days: { type: 'string', default: '30' },
    instrument: { type: 'string', default: 'Amulet' },
    out: { type: 'string', default: 'public/offer.json' },
  },
});

const ledgerUrl = process.env.PROVIDER_LEDGER_URL ?? 'http://localhost:3975';
const registryUrl = process.env.REGISTRY_URL ?? 'http://scan.localhost:4000';
const token = process.env.PROVIDER_TOKEN ?? localnetToken('app-provider');

const { user } = await ledger<{ user: { primaryParty: string } }>('/v2/authenticated-user');
const provider = user.primaryParty;
const admin = await fetchRegistryAdmin(registryUrl);
const instrumentId = { admin, id: options.instrument };
const { allocationFactory } = await fetchPaymentContext(registryUrl, {
  payer: provider,
  payee: provider,
  amount: options.fee,
  instrumentId,
  requestedAt: new Date().toISOString(),
});

const terms: OfferTerms = {
  provider,
  params: { meta: { values: { plan: options.plan } } },
  fee: options.fee,
  feeInstrumentId: instrumentId,
  licenseDuration: { microseconds: String(Number(options.days) * MICROSECONDS_PER_DAY) },
  allocationFactory,
  // One Amulet contract implements both factories. Another registry can need a separate lookup.
  settlementFactory: allocationFactory,
};

const disclosure = await createOffer(terms);
await writeFile(options.out, `${JSON.stringify({ registryUrl, terms, disclosure }, null, 2)}\n`);
console.log(`Published offer ${disclosure.contractId} to ${options.out}`);

async function createOffer(createArguments: OfferTerms): Promise<Disclosure> {
  const { transaction } = await ledger<{
    transaction: {
      synchronizerId: string;
      events: { CreatedEvent: Omit<Disclosure, 'synchronizerId'> }[];
    };
  }>('/v2/commands/submit-and-wait-for-transaction', {
    commands: {
      commandId: randomUUID(),
      actAs: [provider],
      commands: [{ CreateCommand: { templateId: OFFER_TEMPLATE, createArguments } }],
    },
    transactionFormat: {
      transactionShape: 'TRANSACTION_SHAPE_ACS_DELTA',
      eventFormat: {
        filtersByParty: {
          [provider]: {
            cumulative: [
              {
                identifierFilter: { WildcardFilter: { value: { includeCreatedEventBlob: true } } },
              },
            ],
          },
        },
        verbose: false,
      },
    },
  });
  const { templateId, contractId, createdEventBlob } = transaction.events[0].CreatedEvent;
  return {
    templateId,
    contractId,
    createdEventBlob,
    synchronizerId: transaction.synchronizerId,
  };
}

async function ledger<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(new URL(path, ledgerUrl), {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`${path} returned HTTP ${response.status}: ${await response.text()}`);
  }
  return (await response.json()) as T;
}

/** Signs a token with the public secret that every shared-secret LocalNet uses. */
function localnetToken(subject: string): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const content = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({
    sub: subject,
    aud: 'https://canton.network.global',
  })}`;
  return `${content}.${createHmac('sha256', 'unsafe').update(content).digest('base64url')}`;
}
