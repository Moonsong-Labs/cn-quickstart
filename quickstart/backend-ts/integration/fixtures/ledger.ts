// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { randomUUID } from 'node:crypto';
import { ContractId } from '@daml/types';
import { AppInstallRequest } from '../../src/daml/licensing.ts';
import type { LedgerConnection } from '../../src/integrations/ledger/connect.ts';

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
