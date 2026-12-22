import { expect, onTestFinished, test } from 'vitest';
import { createLedgerClient } from '../src/integrations/ledger/client.ts';
import { startServer } from './fixtures/server.ts';

// A simulated Ledger API keeps this test independent of LocalNet. The SDK client is real.
test('Preserves token acquisition failures without contacting the ledger', async () => {
  const failure = new Error('Token provider unavailable');
  let requestCount = 0;
  const server = await startServer({
    fetch() {
      requestCount += 1;
      return Response.json({ version: '3.5.2' });
    },
  });
  onTestFinished(() => server.stop());

  await expect(
    createLedgerClient({
      baseUrl: server.url,
      accessTokenProvider: {
        getAccessToken: () => Promise.reject(failure),
        getAuthContext: () => Promise.reject(failure),
      },
    }),
  ).rejects.toMatchObject({
    message: 'Failed to initialize Ledger API client',
    cause: failure,
  });
  expect(requestCount).toBe(0);
});
