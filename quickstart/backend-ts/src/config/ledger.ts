import { AuthMode, readAuthMode, readProviderIssuer } from './auth-mode.ts';
import { readServiceUrl } from './service-url.ts';

/** Bounds each Ledger HTTP request; canceling the request does not roll back a submitted command. */
export const LEDGER_REQUEST_TIMEOUT_MS = 10_000;

/** Provides the participant HTTP endpoint and user ID submitted with Ledger commands. */
export interface LedgerConfig {
  baseUrl: URL;
  ledgerUserId: string;
}

/** Accepts environment values without requiring or modifying the process environment. */
type Environment = Readonly<Record<string, string | undefined>>;

/** Trims a required setting and throws a named configuration error when it is blank. */
function required(env: Environment, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`${name} is required for Ledger API access`);
  return value;
}

/** Reads the required endpoint and user ID. */
export function readLedgerConfig(env: Environment = process.env): LedgerConfig {
  return {
    baseUrl: readServiceUrl('LEDGER_API', env),
    ledgerUserId: required(env, 'LEDGER_API_USER_ID'),
  };
}

/** Supplies OAuth2 service credentials and explicit permission to use an HTTP issuer. */
export interface ClientCredentialsConfig {
  method: 'client_credentials';
  issuer: URL;
  clientId: string;
  clientSecret: string;
  allowHttp: boolean;
}

/** Selects either an unchanged onboarding token or credentials for fetching service tokens. */
export type LedgerAuthConfig = { method: 'static'; token: string } | ClientCredentialsConfig;

/**
 * Defaults to shared-secret and validates settings for the selected authentication mode.
 * OAuth2 requires an HTTPS issuer unless LEDGER_OAUTH_ALLOW_HTTP=true; issuer credentials,
 * queries, and fragments are rejected. Invalid or missing settings throw before connection.
 */
export function readLedgerAuthConfig(env: Environment = process.env): LedgerAuthConfig {
  const mode = readAuthMode(env);
  if (mode === AuthMode.SharedSecret) {
    return { method: 'static', token: required(env, 'APP_PROVIDER_BACKEND_USER_TOKEN') };
  }
  const { issuer, allowHttp } = readProviderIssuer(env);
  const clientSecret = env.AUTH_APP_PROVIDER_BACKEND_SECRET;
  if (!clientSecret?.trim())
    throw new Error('AUTH_APP_PROVIDER_BACKEND_SECRET is required for Ledger API access');
  return {
    method: 'client_credentials',
    issuer,
    clientId: required(env, 'AUTH_APP_PROVIDER_BACKEND_CLIENT_ID'),
    clientSecret,
    allowHttp,
  };
}
