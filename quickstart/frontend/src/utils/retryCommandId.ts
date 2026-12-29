// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { isAxiosError } from 'axios';
import { generateCommandId } from './commandId';

/** A submitted command whose outcome is unknown. */
export interface PendingCommand {
  commandId: string;
  /** The items that the list showed before the command. */
  known: ReadonlySet<string>;
}

/** True when a failed request may still take effect: no response, or a gateway error. */
function isOutcomeUnknown(error: unknown): boolean {
  if (!isAxiosError(error)) return false;
  const status = error.response?.status;
  return status === undefined || status === 502 || status === 504;
}

/**
 * Submits a command that creates an item, and refreshes the list until it shows the item.
 *
 * A command without an answer can still take effect. If its item then shows in the list, the command
 * succeeded. If not, the command stays in `pending`, and a retry sends the same command ID. The
 * ledger rejects that retry when the first submission took effect, so the item is created once.
 */
export async function submitWithRetryId({
  pending,
  key,
  listed,
  submit,
  refreshUntilShown,
}: {
  pending: Map<string, PendingCommand>;
  /** What the command acts on. Each key has at most one pending command. */
  key: string;
  /** The IDs of the items that the list shows now. */
  listed: readonly string[];
  submit: (commandId: string) => Promise<unknown>;
  /** Refreshes the list, and resolves to `false` when it does not show the item in time. */
  refreshUntilShown: (isShown: (ids: readonly string[]) => boolean) => Promise<boolean>;
}): Promise<void> {
  const earlier = pending.get(key);
  const isRetry = earlier !== undefined && listed.every((id) => earlier.known.has(id));
  const command = isRetry ? earlier : { commandId: generateCommandId(), known: new Set(listed) };
  const isShown = (ids: readonly string[]) => ids.some((id) => !command.known.has(id));

  pending.set(key, command);
  try {
    await submit(command.commandId);
  } catch (error) {
    const mayTakeEffect = isRetry || isOutcomeUnknown(error);
    if (!mayTakeEffect) pending.delete(key);
    if (!mayTakeEffect || !(await refreshUntilShown(isShown))) throw error;
    pending.delete(key);
    return;
  }
  pending.delete(key);
  await refreshUntilShown(isShown);
}
