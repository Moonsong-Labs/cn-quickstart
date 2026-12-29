// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { createLogger } from '../../logging/logger.ts';
import { runInTrace, startTrace } from '../../logging/trace.ts';

const log = createLogger('http');

/** Response header with the trace ID, which finds the request in the logs. */
const TRACE_ID_HEADER = 'x-trace-id';

/**
 * Runs each request in its own trace and logs one line when its response is ready: an error for a
 * 5xx status, and info for any other. Continues the caller's trace when it sends a `traceparent`.
 * Every response carries the trace ID in `x-trace-id`, so a caller can report it.
 * Successful health checks are not logged, because Compose sends one every few seconds.
 */
export function withRequestLog(handle: (request: Request) => Response | Promise<Response>) {
  return (request: Request): Promise<Response> => {
    const { pathname } = new URL(request.url);
    const name = `${request.method} ${pathname}`;
    const trace = startTrace(request.headers.get('traceparent'), name);
    return runInTrace(trace, async () => {
      const startedAt = performance.now();
      const response = await handle(request);
      response.headers.set(TRACE_ID_HEADER, trace.traceId);
      const { status } = response;
      if (pathname === '/health' && status === 200) return response;
      const durationMs = Math.round(performance.now() - startedAt);
      log[status >= 500 ? 'error' : 'info'](`${name} ${status} in ${durationMs} ms`, {
        method: request.method,
        path: pathname,
        status,
        durationMs,
      });
      return response;
    });
  };
}
