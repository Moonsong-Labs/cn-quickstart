// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { isJsCantonError } from '@canton-network/core-ledger-client';
import type { LedgerCommonSchemas } from '@canton-network/core-ledger-client-types';
import { LEDGER_REQUEST_TIMEOUT_MS } from '../../config/ledger.ts';
import type { LedgerConnection } from '../../integrations/ledger/connect.ts';
import { LedgerApiError } from '../../integrations/ledger/error.ts';
import type { LedgerEventSummary } from './index.ts';

/** `Module:Entity` of a template ID, without the package ID or name in front. */
function templateName(templateId: string): string {
  return templateId.split(':').slice(1).join(':');
}

/**
 * Reduces a transaction's events to templates and choices, in node order. An exercise through an interface
 * keeps the interface's name, such as the token standard's `AllocationFactory`, not the implementing template.
 * Archived events add nothing that names a step, so they are left out.
 */
export function summarizeEvents(
  events: readonly LedgerCommonSchemas['Event'][],
): LedgerEventSummary[] {
  /** Each summary with its node ID, to sort by. */
  const summaries: { nodeId: number; summary: LedgerEventSummary }[] = [];
  for (const event of events) {
    if ('ExercisedEvent' in event) {
      const exercised = event.ExercisedEvent;
      summaries.push({
        nodeId: exercised.nodeId,
        // An exercise through an interface names the interface, which is what the choice belongs to.
        summary: {
          template: templateName(exercised.interfaceId ?? exercised.templateId),
          choice: exercised.choice,
        },
      });
    } else if ('CreatedEvent' in event) {
      const created = event.CreatedEvent;
      summaries.push({
        nodeId: created.nodeId,
        summary: { template: templateName(created.templateId) },
      });
    }
  }
  return summaries.sort((a, b) => a.nodeId - b.nodeId).map(({ summary }) => summary);
}

/**
 * Creates the lookup that reads one update as `party` sees it, with every exercise and creation in it.
 * Returns null when the ledger has no transaction with that ID for the party. Other failures throw a
 * `LedgerApiError`.
 */
export function createUpdateReader(ledger: LedgerConnection, party: string) {
  /** Reads `updateId`. A missing update gives null; any other failure rejects. */
  return async (updateId: string): Promise<LedgerEventSummary[] | null> => {
    /** The ledger's answer, or null when it has no such update. */
    const response = await ledger.client
      .post(
        '/v2/updates/update-by-id',
        {
          updateId,
          updateFormat: {
            includeTransactions: {
              transactionShape: 'TRANSACTION_SHAPE_LEDGER_EFFECTS',
              eventFormat: { filtersByParty: { [party]: {} }, verbose: false },
            },
          },
        },
        undefined,
        { signal: AbortSignal.timeout(LEDGER_REQUEST_TIMEOUT_MS) },
      )
      .catch((cause: unknown) => {
        if (isJsCantonError(cause) && cause.code === 'UPDATE_NOT_FOUND') return null;
        throw new LedgerApiError('Ledger API update lookup failed', { cause, updateId });
      });
    /** A transaction, or another kind of update that names no step. */
    const update = response?.update;
    if (!update || !('Transaction' in update)) return null;
    return summarizeEvents(update.Transaction.value.events ?? []);
  };
}
