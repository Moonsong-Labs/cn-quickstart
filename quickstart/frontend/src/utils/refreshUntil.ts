// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

const ATTEMPTS = 20;
const DELAY_MS = 250;

/**
 * Fetches until the data shows the effect of a command. The backend's query store follows the ledger
 * with a delay, and stale data still offers the command that just succeeded.
 *
 * Stops early when `fetch` resolves to `undefined`, which means that it failed. Gives up after a few
 * seconds without the effect, so that the caller can continue.
 */
export async function refreshUntil<T>(
  fetch: () => Promise<T | undefined>,
  showsEffect: (data: T) => boolean,
): Promise<void> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const data = await fetch();
    if (data === undefined || showsEffect(data)) return;
    await new Promise((resolve) => setTimeout(resolve, DELAY_MS));
  }
}
