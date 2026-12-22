// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { subscribe } from 'node:diagnostics_channel';
import { currentTrace, traceparent } from './trace.ts';

/** The part of undici's request that this file uses. */
interface OutgoingRequest {
  request: { addHeader(name: string, value: string): void };
}

/** Adds the current trace to a request that `fetch` is about to send. */
function addTraceparent(message: unknown) {
  const trace = currentTrace();
  if (trace) (message as OutgoingRequest).request.addHeader('traceparent', traceparent(trace));
}

/**
 * Makes every later `fetch` carry the trace of the request being handled, so Canton, Splice and the
 * other services log their work under the same trace ID. A `fetch` outside a request, such as during
 * startup, is sent unchanged.
 * It listens to the event that Node.js's `fetch` publishes for each request, because the ledger
 * client drops headers that are passed for a single call.
 * Call it once, at startup. A second call would add a second header.
 */
export function propagateTrace() {
  subscribe('undici:request:create', addTraceparent);
}
