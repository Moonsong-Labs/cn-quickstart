// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { useCallback } from 'react';
import { useToast } from '../stores/toastStore';
import { extractError } from './extractError';

export function useWithErrorHandling(action: string) {
  const { displayError } = useToast();

  return useCallback(
    <T>(fn: () => Promise<T>) => {
      return async (): Promise<T | undefined> => {
        try {
          return await fn();
        } catch (err) {
          const { status, message } = extractError(err);
          if (message) {
            displayError(`${action} reason: ${message}`);
          } else {
            const fallbackByStatus: Partial<Record<number, string>> = {
              400: `Invalid input in ${action}`,
              401: `Unauthorized for ${action}`,
              403: `Forbidden for ${action}`,
              404: `Not Found for ${action}`,
              409: `Conflict in ${action}`,
            };
            displayError(
              (status !== undefined ? fallbackByStatus[status] : undefined) ??
                `Unexpected error for ${action}`,
            );
          }
          return undefined;
        }
      };
    },
    [action, displayError],
  );
}
