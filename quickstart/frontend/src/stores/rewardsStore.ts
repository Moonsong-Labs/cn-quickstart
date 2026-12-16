// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { isAxiosError } from 'axios';
import { useCallback, useEffect, useRef, useState } from 'react';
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
 * A 404 means the backend doesn't serve rewards. A failed refresh keeps the last rewards on screen. A refresh
 * is skipped while the previous request is still running, so an older answer never replaces a newer one.
 */
export function useRewards(): RewardsState {
  /** What the page shows, replaced by each answer. */
  const [state, setState] = useState<RewardsState>({ kind: 'loading' });
  /** True while a request is running. */
  const inFlight = useRef(false);

  /** Asks the backend once and records the answer. Keeps `ready` data when a later request fails. */
  const load = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      /** The typed API client, created once by `api`. */
      const client: Client = await api.getClient();
      /** The backend's answer. Anything but 2xx throws. */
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
    } finally {
      inFlight.current = false;
    }
  }, []);

  useEffect(() => {
    void load();
    /** The refresh timer, cleared when the page unmounts. */
    const intervalId = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(intervalId);
  }, [load]);

  return state;
}
