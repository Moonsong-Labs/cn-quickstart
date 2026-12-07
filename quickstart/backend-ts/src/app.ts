import { Elysia } from 'elysia';
import type { Pool } from 'pg';
import type { ApplicationConfig } from './config/application';
import { AuthMode } from './config/auth-mode';
import { type Config, loadConfig } from './config/env';
import { createApiDocumentation } from './http/plugins/openapi';
import { appInstallationRoutes } from './http/routes/app-installations';
import { featureFlagRoutes } from './http/routes/feature-flags';
import { healthRoutes } from './http/routes/health';
import { licenseRoutes } from './http/routes/licenses';
import { createOidcAuth } from './http/routes/oidc';
import { createSharedSecretAuth } from './http/routes/shared-secret';
import type { LedgerConnection } from './integrations/ledger/connect';
import type { RenewalRegistry } from './modules/licenses';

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
  const app = new Elysia()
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
