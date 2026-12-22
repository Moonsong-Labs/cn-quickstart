// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { setTimeout as delay } from 'node:timers/promises';
import { expect, test } from 'vitest';
import { createLogger } from '../src/logging/logger.ts';
import { runInTrace, startTrace } from '../src/logging/trace.ts';
import { captureLogs } from './fixtures/logs.ts';

const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const CALLER_SPAN_ID = '00f067aa0ba902b7';
const TRACEPARENT = `00-${TRACE_ID}-${CALLER_SPAN_ID}-01`;

test('Writes one JSON line with the field names of the Canton log format', () => {
  const logs = captureLogs();
  createLogger('ledger').warn('First\nsecond', { commandId: 'c1', updateId: undefined });
  const [line, ...others] = logs();
  expect(others).toEqual([]);
  expect(line).toEqual({
    '@timestamp': expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
    level: 'WARN',
    logger_name: 'backend.ledger',
    message: 'First\nsecond',
    commandId: 'c1',
  });
});

test.each([
  ['a valid traceparent', TRACEPARENT],
  ['a later version with extra fields', `01${TRACEPARENT.slice(2)}-extra`],
])('Continues %s in a new span', (_case, traceparent) => {
  const trace = startTrace(traceparent, 'GET /licenses');
  expect(trace).toMatchObject({ traceId: TRACE_ID, parentSpanId: CALLER_SPAN_ID });
  expect(trace.spanId).toMatch(/^[0-9a-f]{16}$/);
  expect(trace.spanId).not.toBe(CALLER_SPAN_ID);
});

test.each([
  ['is missing', null],
  ['is not a traceparent', 'not-a-trace'],
  ['has an all-zero trace ID', `00-${'0'.repeat(32)}-${CALLER_SPAN_ID}-01`],
  ['has an all-zero span ID', `00-${TRACE_ID}-${'0'.repeat(16)}-01`],
  ['has the invalid version ff', `ff-${TRACE_ID}-${CALLER_SPAN_ID}-01`],
  ['has uppercase IDs', TRACEPARENT.toUpperCase()],
  ['has extra fields in version 00', `${TRACEPARENT}-extra`],
])('Starts a new trace when the traceparent %s', (_case, traceparent) => {
  const trace = startTrace(traceparent, 'GET /licenses');
  expect(trace.traceId).toMatch(/^[0-9a-f]{32}$/);
  expect(trace.traceId).not.toBe(TRACE_ID);
  expect(trace.parentSpanId).toBeUndefined();
});

test('Keeps the traces of concurrent requests apart', async () => {
  const logs = captureLogs();
  const log = createLogger('test');
  const traces = ['a', 'b', 'c'].map((name) => startTrace(null, name));
  await Promise.all(
    traces.map((trace, index) =>
      runInTrace(trace, async () => {
        await delay(10 - index * 5);
        log.info(trace.spanName);
      }),
    ),
  );
  log.info('outside');
  const byMessage = Object.fromEntries(logs().map((line) => [line.message, line['trace-id']]));
  expect(byMessage).toEqual({
    ...Object.fromEntries(traces.map((trace) => [trace.spanName, trace.traceId])),
    outside: undefined,
  });
});
