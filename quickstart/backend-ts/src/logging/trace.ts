// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';

/** Where a piece of work belongs in a W3C trace. IDs are lowercase hex. */
export interface Trace {
  /** 32 digits, shared by every service that handles the same request. */
  traceId: string;
  /** 16 digits, naming this backend's part of the trace. */
  spanId: string;
  /** The caller's span. Absent when the trace starts here. */
  parentSpanId?: string;
  /** What this part does, for example `POST /licenses/{id}:renew`. */
  spanName: string;
}

/** Follows each request through its awaits, so concurrent requests never see each other's trace. */
const traces = new AsyncLocalStorage<Trace>();

/**
 * Matches a W3C `traceparent` and captures its trace ID and span ID. Rejects version `ff` and
 * all-zero IDs, which the specification calls invalid. Only versions after `00` may add fields at
 * the end.
 */
const TRACEPARENT =
  /^(?!ff|00-.{52}-)[0-9a-f]{2}-(?!0{32})([0-9a-f]{32})-(?!0{16})([0-9a-f]{16})-[0-9a-f]{2}(?:-|$)/;

/**
 * Returns a new span of the caller's trace. A missing or invalid `traceparent` starts a new trace
 * instead of failing the request.
 */
export function startTrace(traceparent: string | null, spanName: string): Trace {
  const [, traceId, parentSpanId] = TRACEPARENT.exec(traceparent ?? '') ?? [];
  return {
    traceId: traceId ?? randomBytes(16).toString('hex'),
    spanId: randomBytes(8).toString('hex'),
    ...(parentSpanId !== undefined && { parentSpanId }),
    spanName,
  };
}

/** The W3C header value that makes the receiver continue `trace`. It is always marked as sampled. */
export function traceparent(trace: Trace): string {
  return `00-${trace.traceId}-${trace.spanId}-01`;
}

/** Runs `work` with `trace` as the current one, including everything `work` awaits. */
export function runInTrace<T>(trace: Trace, work: () => T): T {
  return traces.run(trace, work);
}

/** The trace of the request being handled, or undefined outside one, such as during startup. */
export function currentTrace(): Trace | undefined {
  return traces.getStore();
}
