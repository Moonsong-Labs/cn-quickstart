import { AsyncResource } from 'node:async_hooks';
import { Pool } from 'pg';
import { createApp } from './app.ts';
import { readApplicationConfig } from './config/application.ts';
import { loadConfig } from './config/env.ts';
import { readPostgresConfig } from './config/postgres.ts';
import { connectLedger } from './integrations/ledger/connect.ts';
import { LedgerApiError } from './integrations/ledger/error.ts';
import { createScanClient } from './integrations/scan/client.ts';
import { createTokenRegistry } from './integrations/token-registry/client.ts';
import { createLogger } from './logging/logger.ts';
import { createCouponReader } from './modules/rewards/coupons.ts';
import { createUpdateReader } from './modules/rewards/ledger.ts';

const log = createLogger('server');

/**
 * Loads configuration, connects to the Ledger, and verifies that the authenticated user
 * matches LEDGER_API_USER_ID and is active before building the app. Any failure rejects.
 * With SCAN_URL set, it also wires the rewards page to Scan, the ledger and PQS. Without it, the page answers 503.
 */
export async function createApplication(env: NodeJS.ProcessEnv = process.env) {
  const config = loadConfig(env);
  const application = readApplicationConfig(env);
  const postgres = readPostgresConfig(env);
  const registry = env.TOKEN_REGISTRY_URL === undefined ? undefined : createTokenRegistry(env);
  if (!registry) log.warn('TOKEN_REGISTRY_URL is not set, so license renewals will fail');
  const ledger = await connectLedger(env);
  const { user } = await ledger.client.get('/v2/authenticated-user').catch((cause: unknown) => {
    throw new LedgerApiError('Failed to verify Ledger API identity', { cause });
  });
  if (!user) throw new Error('Ledger API response is missing the authenticated user');
  if (user.id !== ledger.ledgerUserId)
    throw new Error('Authenticated Ledger API user does not match LEDGER_API_USER_ID');
  if (user.isDeactivated) throw new Error('Authenticated Ledger API user is deactivated');

  const pqs = new Pool(postgres);
  // A pooled connection keeps the trace of the request that opened it, so log outside that trace.
  pqs.on(
    'error',
    AsyncResource.bind(() => log.error('PQS database connection failed')),
  );
  try {
    // Validate the PQS schema even when no contracts have been ingested.
    await pqs
      .query('SELECT contract_id, payload, signatories FROM active() LIMIT 0')
      .catch((cause: unknown) => {
        throw new Error('Failed to verify PQS database', { cause });
      });
    /** The App Provider's party, whose ledger and coupons the rewards page reads. */
    const provider = application.appProvider.partyId;
    /** What the rewards page reads from. Undefined without `SCAN_URL`, so the page answers 503. */
    const rewards =
      env.SCAN_URL === undefined
        ? undefined
        : {
            scan: createScanClient(env),
            readUpdate: createUpdateReader(ledger, provider),
            listCoupons: createCouponReader(pqs, provider),
          };
    if (!rewards) log.warn('SCAN_URL is not set, so the rewards page will answer 503');
    return {
      app: createApp({ ledger, application, pqs, registry, rewards }, config),
      config,
      pqs,
    };
  } catch (error) {
    await pqs.end();
    throw error;
  }
}
