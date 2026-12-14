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
import { createSharedSecretAuth } from './http/routes/shared-secret.ts';
import type { LedgerConnection } from './integrations/ledger/connect.ts';
import type { RenewalRegistry } from './modules/licenses/index.ts';

/** Supplies the initialized Ledger connection and Quickstart party settings to HTTP handlers. */
export interface AppDependencies {
  ledger: LedgerConnection;
  application: ApplicationConfig;
  pqs: Pool;
  registry?: RenewalRegistry;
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
  const { application, pqs, ledger, registry } = dependencies;
  const { appProvider, authMode } = application;
  const { routes, resolveCaller } =
    authMode === AuthMode.SharedSecret
      ? createSharedSecretAuth(appProvider)
      : createOidcAuth(appProvider, application.oidc);
  return app
    .use(routes)
    .use(appInstallationRoutes(pqs, ledger, appProvider.partyId, resolveCaller))
    .use(licenseRoutes(pqs, ledger, appProvider.partyId, resolveCaller, registry))
    .use(healthRoutes)
    .use(featureFlagRoutes(authMode));
}
