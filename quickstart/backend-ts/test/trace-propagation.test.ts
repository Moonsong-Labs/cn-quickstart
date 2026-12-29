// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { afterAll, beforeAll, expect, test } from 'vitest';
import { createLedgerClient } from '../src/integrations/ledger/client.ts';
import { createStaticTokenProvider } from '../src/integrations/ledger/token-provider.ts';
import { propagateTrace } from '../src/logging/propagate.ts';
import { runInTrace, startTrace } from '../src/logging/trace.ts';
import { startServer, type TestServer } from './fixtures/server.ts';

/** Answers with the `traceparent` it received as the user ID, which the ledger client passes on. */
let participant: TestServer;

beforeAll(async () => {
  propagateTrace();
  participant = await startServer({
    fetch(request) {
      if (new URL(request.url).pathname === '/v2/version')
        return Response.json({ version: '3.5.2' });
      return Response.json({ user: { id: request.headers.get('traceparent') } });
    },
  });
});

afterAll(() => participant.stop());

/** Calls the participant through the real ledger client and returns the `traceparent` it received. */
async function received() {
  const client = await createLedgerClient({
    baseUrl: participant.url,
    accessTokenProvider: createStaticTokenProvider({ token: 't', ledgerUserId: 'u' }),
  });
  return (await client.get('/v2/authenticated-user')).user.id;
}

test('Sends each concurrent ledger call under the trace of its own request', async () => {
  const traces = ['a', 'b', 'c'].map((name) => startTrace(null, name));
  const headers = await Promise.all(traces.map((trace) => runInTrace(trace, received)));
  expect(headers).toEqual(traces.map(({ traceId, spanId }) => `00-${traceId}-${spanId}-01`));
});

test('Sends no trace outside a request', async () => {
  expect(await received()).toBeNull();
});
