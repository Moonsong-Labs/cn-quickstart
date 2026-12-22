// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { randomUUID } from 'node:crypto';
import { ContractId } from '@daml/types';
import { AppInstallRequest } from '../../src/daml/licensing.ts';
import { createLedgerClient } from '../../src/integrations/ledger/client.ts';
import type { LedgerConnection } from '../../src/integrations/ledger/connect.ts';
import { createStaticTokenProvider } from '../../src/integrations/ledger/token-provider.ts';

/** Connects to the App User's participant with the onboarded wallet identity, and returns its party. */
export async function connectAppUser(): Promise<{ user: LedgerConnection; userParty: string }> {
  const {
    APP_USER_LEDGER_API_URL: url,
    APP_USER_PARTY: userParty,
    APP_USER_TOKEN: token,
    APP_USER_LEDGER_USER_ID: ledgerUserId,
  } = process.env;
  if (!url || !userParty || !token || !ledgerUserId)
    throw new Error('Missing integration App User identity');
  const client = await createLedgerClient({
    baseUrl: new URL(url),
    accessTokenProvider: createStaticTokenProvider({ token, ledgerUserId }),
  });
  return { user: { client, ledgerUserId }, userParty };
}

/** Creates an installation request as its user and returns the contract ID. */
export async function createAppInstallRequest(
  { client, ledgerUserId }: LedgerConnection,
  request: AppInstallRequest,
) {
  const { transaction } = await client.post('/v2/commands/submit-and-wait-for-transaction', {
    commands: {
      userId: ledgerUserId,
      commandId: randomUUID(),
      actAs: [request.user],
      commands: [
        {
          CreateCommand: {
            templateId: AppInstallRequest.templateId,
            createArguments: AppInstallRequest.encode(request),
          },
        },
      ],
    },
  });
  const [event] = transaction.events;
  if (!event || !('CreatedEvent' in event)) throw new Error('Installation request was not created');
  return ContractId(AppInstallRequest).decoder.runWithException(event.CreatedEvent.contractId);
}

/** Returns the created events of the active contracts of a template that a party can see. */
export async function activeContracts(
  { client }: LedgerConnection,
  party: string,
  templateId: string,
) {
  const { offset } = await client.get('/v2/state/ledger-end');
  if (offset === undefined) throw new Error('Ledger API did not return a ledger-end offset');
  const contracts = await client.post('/v2/state/active-contracts', {
    activeAtOffset: offset,
    eventFormat: {
      filtersByParty: {
        [party]: {
          cumulative: [{ identifierFilter: { TemplateFilter: { value: { templateId } } } }],
        },
      },
      verbose: false,
    },
  });
  return contracts.flatMap(({ contractEntry }) =>
    contractEntry && 'JsActiveContract' in contractEntry
      ? [contractEntry.JsActiveContract.createdEvent]
      : [],
  );
}
