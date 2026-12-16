import { node } from '@elysia/node';
import { Elysia } from 'elysia';
import type { Pool } from 'pg';
import type { ApplicationConfig } from './config/application.ts';
import { AuthMode } from './config/auth-mode.ts';
import { type Config, loadConfig } from './config/env.ts';
import { createApiDocumentation } from './http/plugins/openapi.ts';
import { featureFlagRoutes } from './http/routes/feature-flags.ts';
import { healthRoutes } from './http/routes/health.ts';
import { oidcRoutes } from './http/routes/oidc.ts';
import { sharedSecretRoutes } from './http/routes/shared-secret.ts';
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

/**
 * Accepts dependencies first and decorates the app with ledger and application settings.
 * Registers HTTP routes and includes API documentation when configuration enables it.
 */
export function createApp(dependencies: AppDependencies, config: Config = loadConfig()) {
  const app = new Elysia({ adapter: node() })
    .decorate('ledger', dependencies.ledger)
    .decorate('application', dependencies.application)
    .decorate('pqs', dependencies.pqs);
  if (config.apiDocsEnabled) app.use(createApiDocumentation());
  const { application, pqs, ledger, registry, rewards } = dependencies;
  if (application.authMode === AuthMode.SharedSecret) {
    app.use(sharedSecretRoutes(application.appProvider, pqs, ledger, registry, rewards));
  } else {
    app.use(oidcRoutes(application.appProvider, application.oidc, pqs, ledger, registry, rewards));
  }
  return app.use(healthRoutes).use(featureFlagRoutes(dependencies.application.authMode));
}
