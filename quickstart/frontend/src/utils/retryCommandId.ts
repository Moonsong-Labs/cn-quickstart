// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { isAxiosError } from 'axios';
import { generateCommandId } from './commandId';

/**
 * True when a failed request may still take effect: no response, a gateway error, or a 409 with
 * Retry-After, which the backend sends while the original command is in progress.
 */
function isOutcomeUnknown(error: unknown): boolean {
  if (!isAxiosError(error)) return false;
  const { response } = error;
  if (!response || response.status === 502 || response.status === 504) return true;
  return response.status === 409 && response.headers['retry-after'] !== undefined;
}

/**
 * Submits with the command ID left in `pending` under this key, or a new one. Keeps the ID while the
 * outcome is unknown, so the ledger can reject a retry as a duplicate. Any other result drops it.
 */
export async function withRetryCommandId<T>(
  pending: Map<string, string>,
  key: string,
  submit: (commandId: string) => Promise<T>,
): Promise<T> {
  const commandId = pending.get(key) ?? generateCommandId();
  pending.set(key, commandId);
  try {
    const result = await submit(commandId);
    pending.delete(key);
    return result;
  } catch (error) {
    if (!isOutcomeUnknown(error)) pending.delete(key);
    throw error;
  }
}
