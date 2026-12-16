import { Elysia, t } from 'elysia';
import * as oidc from 'openid-client';
import type { Pool } from 'pg';
import { createAdminBearerVerifier } from '../../auth/admin-bearer.ts';
import { Sessions } from '../../auth/sessions.ts';
import type { ApplicationConfig } from '../../config/application.ts';
import type { LedgerConnection } from '../../integrations/ledger/connect.ts';
import type { RenewalRegistry } from '../../modules/licenses/index.ts';
import type { RewardSources } from '../../modules/rewards/index.ts';

import { redirectTo } from '../redirect.ts';
import { appInstallationRoutes } from './app-installations.ts';
import { licenseRoutes } from './licenses.ts';
import { initialRegistrations, type OidcRegistration, oidcTenantRoutes } from './oidc-tenants.ts';
import { rewardRoutes } from './rewards.ts';

const loginLifetimeSeconds = 300;

/** Recognizes rejected authorization attempts; transport, configuration and server failures fall through. */
function isLoginRejection(error: unknown): boolean {
  if (error instanceof oidc.ResponseBodyError)
    return error.status < 500 && error.error === 'invalid_grant';
  if (error instanceof oidc.AuthorizationResponseError)
    return [
      'access_denied',
      'login_required',
      'interaction_required',
      'consent_required',
      'account_selection_required',
    ].includes(error.error);
  if (!(error instanceof oidc.ClientError)) return false;
  if (error.code === 'OAUTH_INVALID_RESPONSE') {
    // The library uses this code for both callback validation and malformed provider responses.
    const context = error.cause instanceof Error ? error.cause.cause : undefined;
    return (
      !!context &&
      typeof context === 'object' &&
      ('parameters' in context || 'signature' in context)
    );
  }
  return [
    'OAUTH_JWT_CLAIM_COMPARISON_FAILED',
    'OAUTH_JWT_TIMESTAMP_CHECK_FAILED',
    'OAUTH_KEY_SELECTION_FAILED',
  ].includes(error.code ?? '');
}

/** Registers tenant login, callback, and session-backed user endpoints. */
export function oidcRoutes(
  provider: ApplicationConfig['appProvider'],
  options: NonNullable<ApplicationConfig['oidc']>,
  pqs: Pool,
  ledger: LedgerConnection,
  registry?: RenewalRegistry,
  rewards?: RewardSources,
) {
  const registrations = initialRegistrations(provider, options);
  // Keep the verified tenant with the session so /user and logout use the same registration.
  const sessions = new Sessions<{
    name: string | null;
    party: string;
    csrf: string;
    idToken: string;
    registration: OidcRegistration;
    config: oidc.Configuration;
  }>();
  const cookieOptions = {
    path: '/',
    sameSite: 'lax',
    secure: options.publicOrigin.startsWith('https:'),
  } as const;
  // Bind each pending callback to the registration and redirect URI that started the login.
  const attempts = new Map<
    string,
    {
      state: string;
      nonce: string;
      verifier: string;
      expires: number;
      registration: OidcRegistration;
      config: oidc.Configuration;
      redirectUri: string;
    }
  >();
  let configuration: Promise<oidc.Configuration> | undefined;

  let verifyBearer: ReturnType<typeof createAdminBearerVerifier> | undefined;

  /** Loads public-client metadata. */
  function discoverClient(issuer: URL, clientId: string) {
    const allowHttp = issuer.protocol === 'http:' && options.allowHttp;
    return oidc.discovery(issuer, clientId, { token_endpoint_auth_method: 'none' }, oidc.None(), {
      timeout: 10,
      execute: [
        oidc.enableNonRepudiationChecks,
        ...(allowHttp ? [oidc.allowInsecureRequests] : []),
      ],
    });
  }

  /** Shares discovery between browser login and bearer requests, retrying after failures. */
  function discover() {
    configuration ??= discoverClient(options.issuer, options.clientId).catch((error) => {
      configuration = undefined;
      throw error;
    });
    return configuration;
  }

  /** Whether this session may administer tenants (provider issuer and AppProvider party). */
  function isAppProviderAdmin(session: { party: string; registration: OidcRegistration }): boolean {
    return (
      session.registration.tenant.issuerUrl === options.issuer.href &&
      session.party === provider.partyId
    );
  }

  /** Verifies an explicit bearer using the configured AppProvider issuer. */
  async function authenticateBearer(authorization: string) {
    /** Discovered metadata for the trusted issuer. */
    const config = await discover();
    verifyBearer ??= createAdminBearerVerifier(
      config.serverMetadata(),
      provider,
      options.adminBearer,
    );
    return verifyBearer(authorization);
  }

  /** Requires the session's CSRF token in both the cookie and header on mutations. */
  function hasValidCsrf(request: Request, csrfCookie: unknown, sessionToken: string) {
    return (
      request.method === 'GET' ||
      request.method === 'HEAD' ||
      (sessionToken === csrfCookie && sessionToken === request.headers.get('x-xsrf-token'))
    );
  }

  /** Authorizes a trusted AppProvider bearer or a provider session with CSRF on mutations. */
  async function authorizeAppProvider(request: Request, sessionId: unknown, csrfCookie: unknown) {
    /** An explicit bearer takes precedence over a session cookie. */
    const authorization = request.headers.get('authorization');
    if (authorization !== null) return (await authenticateBearer(authorization)) ? 200 : 401;
    /** The session must belong to the trusted issuer and configured provider party. */
    const session = sessions.read(sessionId);
    if (!session) return 401;
    if (!isAppProviderAdmin(session)) return 403;
    if (!hasValidCsrf(request, csrfCookie, session.csrf)) return 403;
    return 200;
  }

  /** Resolves a trusted bearer or an OIDC browser session, checking CSRF on mutations. */
  async function authenticatedParty(request: Request, sessionId: unknown, csrfCookie?: unknown) {
    const authorization = request.headers.get('authorization');
    if (authorization !== null) return (await authenticateBearer(authorization))?.partyId ?? null;
    const session = sessions.read(sessionId);
    if (!session) return null;
    return hasValidCsrf(request, csrfCookie, session.csrf) ? session.party : 403;
  }

  return new Elysia({ name: 'oidc' })
    .onTransform(({ set }) => {
      set.headers['cache-control'] = 'no-store';
    })
    .use(
      appInstallationRoutes(
        pqs,
        ledger,
        provider.partyId,
        async (request, sessionId, csrfCookie) => {
          /** Explicit bearer credentials take precedence over a browser session. */
          const authorization = request.headers.get('authorization');
          if (authorization !== null)
            return (await authenticateBearer(authorization))?.partyId ?? null;
          /** Browser sessions require CSRF for writes, including customer cancellations. */
          const session = sessions.read(sessionId);
          if (!session) return null;
          return hasValidCsrf(request, csrfCookie, session.csrf) ? session.party : 403;
        },
        authorizeAppProvider,
      ),
    )
    .use(
      licenseRoutes(
        pqs,
        ledger,
        provider.partyId,
        authenticatedParty,
        authorizeAppProvider,
        registry,
      ),
    )
    .use(rewardRoutes(provider.partyId, rewards, authorizeAppProvider))
    .use(
      oidcTenantRoutes(
        registrations,
        options.allowHttp,
        discoverClient,
        authorizeAppProvider,
        /** Revokes sessions and unfinished browser logins belonging to this registration. */
        (registration) => {
          sessions.revokeWhere((session) => session.registration === registration);
          for (const [id, attempt] of attempts) {
            if (attempt.registration === registration) attempts.delete(id);
          }
        },
      ),
    )
    .get(
      '/login-links',
      () =>
        Array.from(registrations, ([id, { tenant }]) => ({
          name: tenant.tenantId,
          url: `/oauth2/authorization/${encodeURIComponent(id)}`,
        })),
      {
        response: t.Array(t.Object({ name: t.String(), url: t.String() })),
        detail: { operationId: 'listLinks', tags: ['Auth'] },
      },
    )
    .get(
      '/oauth2/authorization/:registrationId',
      async ({ params: { registrationId }, cookie: { OIDC_LOGIN }, status }) => {
        try {
          const registration = registrations.get(registrationId);
          if (!registration) return status(404, null);
          const config = registration.config ?? (await discover());
          const redirectUri = new URL(
            `/login/oauth2/code/${encodeURIComponent(registrationId)}`,
            options.publicOrigin,
          ).href;
          // Only the PKCE challenge travels in the redirect. The verifier stays here for the code exchange.
          const verifier = oidc.randomPKCECodeVerifier();
          const state = oidc.randomState();
          const nonce = oidc.randomNonce();
          const url = oidc.buildAuthorizationUrl(config, {
            response_type: 'code',
            scope: 'openid',
            redirect_uri: redirectUri,
            state,
            nonce,
            code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
            code_challenge_method: 'S256',
          });
          // The callback cookie holds an opaque ID for this pending attempt, which expires after five minutes.
          const id = crypto.randomUUID();
          attempts.set(id, {
            registration,
            config,
            redirectUri,
            state,
            nonce,
            verifier,
            expires: Date.now() + loginLifetimeSeconds * 1000,
          });
          setTimeout(() => attempts.delete(id), loginLifetimeSeconds * 1000).unref();
          OIDC_LOGIN.set({
            value: id,
            httpOnly: true,
            secure: options.publicOrigin.startsWith('https:'),
            sameSite: 'lax',
            path: '/login/oauth2/code',
            maxAge: loginLifetimeSeconds,
          });
          return redirectTo(url.href);
        } catch (error) {
          console.error(
            'OIDC authorization could not start',
            error instanceof Error ? error.name : 'unknown error',
          );
          return status(500, { message: 'Internal Server Error' });
        }
      },
    )
    .get(
      '/login/oauth2/code/:registrationId',
      async ({
        params: { registrationId },
        request,
        cookie: { OIDC_LOGIN, JSESSIONID, 'XSRF-TOKEN': xsrf },
        status,
      }) => {
        const id = OIDC_LOGIN.value;
        const attempt = typeof id === 'string' ? attempts.get(id) : undefined;
        if (typeof id === 'string') attempts.delete(id);
        OIDC_LOGIN.set({
          value: '',
          path: '/login/oauth2/code',
          httpOnly: true,
          maxAge: 0,
          sameSite: 'lax',
          secure: options.publicOrigin.startsWith('https:'),
        });
        if (
          !attempt ||
          attempt.expires <= Date.now() ||
          registrations.get(registrationId) !== attempt.registration
        )
          return redirectTo('/login?error');

        // Consume the attempt before the exchange so concurrent callbacks cannot reuse it.
        const url = new URL(attempt.redirectUri);
        url.search = new URL(request.url).search;
        try {
          const tokens = await oidc.authorizationCodeGrant(attempt.config, url, {
            expectedState: attempt.state,
            expectedNonce: attempt.nonce,
            pkceCodeVerifier: attempt.verifier,
            idTokenExpected: true,
          });
          // Deletion can complete while the provider is exchanging the code or verifying its signature.
          if (registrations.get(registrationId) !== attempt.registration)
            return redirectTo('/login?error');
          const claims = tokens.claims();
          if (!claims || !tokens.id_token) return redirectTo('/login?error');
          const party =
            options.testProfile && typeof claims.party_id === 'string'
              ? claims.party_id
              : attempt.registration.tenant.partyId;
          // The frontend echoes the readable cookie in X-XSRF-TOKEN on logout.
          const csrf = crypto.randomUUID();
          const session = sessions.open(
            {
              name: typeof claims.name === 'string' ? claims.name : null,
              party,
              csrf,
              idToken: tokens.id_token,
              registration: attempt.registration,
              config: attempt.config,
            },
            JSESSIONID.value,
          );
          JSESSIONID.set({ ...cookieOptions, value: session, httpOnly: true });
          xsrf.set({ ...cookieOptions, value: csrf, httpOnly: false });
          return redirectTo('/');
        } catch (error) {
          if (isLoginRejection(error)) return redirectTo('/login?error');
          // Record only the library code and upstream status; error bodies may contain credentials.
          const upstream =
            error instanceof oidc.ResponseBodyError
              ? error.status
              : error instanceof Error && error.cause instanceof Response
                ? error.cause.status
                : undefined;
          console.error('OIDC callback failed', {
            code:
              error instanceof oidc.ClientError
                ? error.code
                : error instanceof Error
                  ? error.name
                  : 'unknown',
            upstream,
          });
          return status(500, { message: 'Internal Server Error' });
        }
      },
    )
    .get(
      '/user',
      /** Returns the signed-in user. Admin is the AppProvider party on the provider issuer. */
      ({ cookie: { JSESSIONID }, status }) => {
        const user = sessions.read(JSESSIONID.value);
        if (!user) return status(401, null);
        const tenant = user.registration.tenant;
        const isAdmin = isAppProviderAdmin(user);
        /** Keeps tenant and party identifiers from being reported as the reserved admin role. */
        const identityRoles = [tenant.tenantId, user.party].filter((role) => role !== 'ROLE_ADMIN');
        return {
          name: user.name,
          party: user.party,
          roles: isAdmin ? ['ROLE_ADMIN', ...identityRoles] : identityRoles,
          isAdmin,
          walletUrl: tenant.walletUrl,
        };
      },
      { detail: { operationId: 'getAuthenticatedUser', tags: ['Auth'] } },
    )
    .post(
      '/logout',
      async ({ cookie: { JSESSIONID, 'XSRF-TOKEN': xsrf }, headers, status }) => {
        const session = sessions.read(JSESSIONID.value);
        const csrf = headers['x-xsrf-token'];
        // Check the header against the cookie also without a session: a cross-site form POST
        // carries neither, and its response could still delete the cookies.
        if (!csrf || csrf !== xsrf.value || (session && csrf !== session.csrf)) {
          return status(403, null);
        }
        // Revoke local access even when the provider has no logout endpoint.
        sessions.invalidate(JSESSIONID.value);
        JSESSIONID.set({ ...cookieOptions, value: '', httpOnly: true, maxAge: 0 });
        xsrf.set({ ...cookieOptions, value: '', httpOnly: false, maxAge: 0 });
        if (!session?.config.serverMetadata().end_session_endpoint) return redirectTo('/');
        return redirectTo(
          oidc.buildEndSessionUrl(session.config, { id_token_hint: session.idToken }).href,
        );
      },
      { parse: 'none' },
    );
}
