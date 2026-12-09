// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { readPostgresConfig } from '../src/config/postgres.ts';
import { License } from '../src/daml/licensing.ts';
import { createLedgerClient } from '../src/integrations/ledger/client.ts';
import { connectLedger } from '../src/integrations/ledger/connect.ts';
import { exerciseChoice } from '../src/integrations/ledger/exercise.ts';
import { createStaticTokenProvider } from '../src/integrations/ledger/token-provider.ts';
import { findActiveById } from '../src/integrations/pqs/contracts.ts';
import { createAppInstallRequest } from '../src/modules/app-installations/index.ts';

const { APP_PROVIDER_PARTY: providerParty, APP_USER_PARTY: userParty } = process.env;
if (!providerParty || !userParty) throw new Error('Missing LocalNet fixture parties');

const [action, value] = process.argv.slice(2);
if (!value) throw new Error('Missing LocalNet fixture argument');

if (action === 'request') {
  const {
    APP_USER_LEDGER_API_URL: ledgerUrl,
    APP_USER_LEDGER_USER_ID: ledgerUserId,
    APP_USER_TOKEN: token,
  } = process.env;
  if (!ledgerUrl || !ledgerUserId || !token) throw new Error('Missing LocalNet App User identity');
  const client = await createLedgerClient({
    baseUrl: new URL(ledgerUrl),
    accessTokenProvider: createStaticTokenProvider({ ledgerUserId, token }),
  });
  await createAppInstallRequest(
    { client, ledgerUserId },
    { provider: providerParty, user: userParty, meta: { values: { integrationTest: value } } },
    randomUUID(),
  );
} else if (action === 'renewal') {
  const pqs = new Pool(readPostgresConfig());
  try {
    // The browser already confirmed this license is visible through PQS.
    const license = await findActiveById(pqs, License, value);
    if (
      !license ||
      license.payload.provider !== providerParty ||
      license.payload.user !== userParty
    )
      throw new Error('Browser fixture license is missing or belongs to a different party');
    await exerciseChoice(await connectLedger(), {
      contractId: license.contractId,
      choice: License.License_Renew,
      commandId: randomUUID(),
      actAs: [providerParty],
      argument: {
        requestId: randomUUID(),
        licenseFeeInstrumentId: { admin: providerParty, id: 'test-instrument' },
        licenseFeeAmount: '1.2500000000',
        licenseExtensionDuration: { microseconds: '86400000000' },
        requestedAt: license.payload.expiresAt,
        settleBefore: new Date(Date.now() + 3_600_000).toISOString(),
        description: 'M5 browser renewal',
      },
    });
  } finally {
    await pqs.end();
  }
} else {
  throw new Error('Unknown LocalNet fixture action');
}
