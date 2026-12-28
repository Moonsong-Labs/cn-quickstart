// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { refreshUntil } from '../src/utils/refreshUntil';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const isFresh = (data: string) => data === 'fresh';

test('fetches again while the data is stale, and stops when it shows the effect', async () => {
  const fetch = vi.fn(async () => 'fresh').mockResolvedValueOnce('stale');
  const refresh = refreshUntil(fetch, isFresh);
  await vi.runAllTimersAsync();
  await refresh;
  expect(fetch).toHaveBeenCalledTimes(2);
});

test('stops at a failed fetch, so that one outage gives one error message', async () => {
  const fetch = vi.fn(async () => undefined);
  const refresh = refreshUntil(fetch, isFresh);
  await vi.runAllTimersAsync();
  await refresh;
  expect(fetch).toHaveBeenCalledTimes(1);
});

test('gives up when the effect never shows, so that the actions do not stay disabled', async () => {
  const fetch = vi.fn(async () => 'stale');
  const refresh = refreshUntil(fetch, isFresh);
  await vi.advanceTimersByTimeAsync(10_000);
  await expect(refresh).resolves.toBeUndefined();
});
