import { node } from '@elysia/node';
import { Elysia } from 'elysia';
import type { Pool } from 'pg';
import type { ApplicationConfig } from './config/application.ts';
import { AuthMode } from './config/auth-mode.ts';
import { type Config, loadConfig } from './config/env.ts';
import { createApiDocumentation } from './http/plugins/openapi.ts';
import { appInstallationRoutes } from './http/routes/app-installations.ts';
import { featureFlagRoutes } from './http/routes/feature-flags.ts';
import { healthRoutes } from './http/routes/health.ts';
import { licenseRoutes } from './http/routes/licenses.ts';
import { createOidcAuth } from './http/routes/oidc.ts';
import { rewardRoutes } from './http/routes/rewards.ts';
import { createSharedSecretAuth } from './http/routes/shared-secret.ts';
import type { LedgerConnection } from './integrations/ledger/connect.ts';
import type { RenewalRegistry } from './modules/licenses/index.ts';
import type { RewardSources } from './modules/rewards/index.ts';

/** Supplies the initialized Ledger connection and Quickstart party settings to HTTP handlers. */
export interface AppDependencies {
  ledger: LedgerConnection;
  application: ApplicationConfig;
  pqs: Pool;
  registry?: RenewalRegistry;
  /** Where the rewards page reads from. Absent when Scan is not configured, and `GET /rewards` answers 503. */
  rewards?: RewardSources;
}

/** Mounts the selected authentication routes and shares their caller resolver with each feature. */
export function createApp(dependencies: AppDependencies, config: Config = loadConfig()) {
  const app = new Elysia({ adapter: node() });
  if (config.apiDocsEnabled) app.use(createApiDocumentation());
  const { application, pqs, ledger, registry, rewards } = dependencies;
  const { appProvider, authMode } = application;
  const { routes, resolveCaller } =
    authMode === AuthMode.SharedSecret
      ? createSharedSecretAuth(appProvider)
      : createOidcAuth(appProvider, application.oidc);
  return app
    .use(routes)
    .use(appInstallationRoutes(pqs, ledger, appProvider.partyId, resolveCaller))
    .use(licenseRoutes(pqs, ledger, appProvider.partyId, resolveCaller, registry))
    .use(rewardRoutes(appProvider.partyId, rewards, resolveCaller))
    .use(healthRoutes)
    .use(featureFlagRoutes(authMode));
}
