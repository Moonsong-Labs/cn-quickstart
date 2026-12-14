// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { isAxiosError } from 'axios';
import { useCallback, useEffect, useState } from 'react';
import api from '../api';
import type { AppRewards, Client } from '../openapi.d.ts';

/** How often the page asks for fresh rewards. A LocalNet round lasts a minute. */
const REFRESH_MS = 10_000;

/**
 * What the Rewards page can show.
 * `loading`: before the first answer. `ready`: the App Provider's rewards. `unsupported`: the backend has no
 * rewards endpoint, which is the Java backend. `error`: the request failed, with a message for the page.
 */
export type RewardsState =
  | { kind: 'loading' }
  | { kind: 'ready'; rewards: AppRewards }
  | { kind: 'unsupported' }
  | { kind: 'error'; message: string };

/**
 * Fetches the App Provider's rewards on mount and every `REFRESH_MS` after that, and stops when the page unmounts.
 * A 404 means the backend doesn't serve rewards. A failed refresh keeps the last rewards on screen.
 */
export function useRewards(): RewardsState {
  const [state, setState] = useState<RewardsState>({ kind: 'loading' });

  /** Asks the backend once and records the answer. Keeps `ready` data when a later request fails. */
  const load = useCallback(async () => {
    try {
      const client: Client = await api.getClient();
      const response = await client.getAppRewards();
      setState({ kind: 'ready', rewards: response.data });
    } catch (error) {
      if (isAxiosError(error) && error.response?.status === 404) {
        setState({ kind: 'unsupported' });
        return;
      }
      /** The backend's problem message, or a generic one when it sent none. */
      const message =
        (isAxiosError(error) && (error.response?.data as { message?: string })?.message) ||
        'The backend could not load the rewards.';
      setState((previous) => (previous.kind === 'ready' ? previous : { kind: 'error', message }));
    }
  }, []);

  useEffect(() => {
    void load();
    const intervalId = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(intervalId);
  }, [load]);

  return state;
}
