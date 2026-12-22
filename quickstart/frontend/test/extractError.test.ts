// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { AxiosError, AxiosHeaders } from 'axios';
import { expect, test } from 'vitest';
import { extractError } from '../src/utils/extractError';

/** What axios throws for a 409 response with these headers. */
function conflict(headers: Record<string, string>) {
  return new AxiosError('Request failed', AxiosError.ERR_BAD_REQUEST, undefined, undefined, {
    status: 409,
    statusText: 'Conflict',
    data: { message: 'Already renewed' },
    headers,
    config: { headers: new AxiosHeaders() },
  });
}

test('Adds the trace ID of the response to the message', () => {
  expect(extractError(conflict({ 'x-trace-id': '4bf92f35' }))).toEqual({
    status: 409,
    message: 'Already renewed (trace ID 4bf92f35)',
  });
});

test('Leaves the message alone when the backend sends no trace ID', () => {
  expect(extractError(conflict({})).message).toBe('Already renewed');
});

test('Handles a request that got no response', () => {
  expect(extractError(new AxiosError('Network Error')).message).toBe('HTTP Unknown error');
});
