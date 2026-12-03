import { Elysia } from 'elysia';
import type { Pool } from 'pg';
import { Sessions } from '../../auth/sessions';
import { resolveSharedSecretUser } from '../../auth/shared-secret-user';
import type { LedgerConnection } from '../../integrations/ledger/connect';
import type { RenewalRegistry } from '../../modules/licenses';
import type { SharedSecretTenant } from '../../modules/tenants';

import { appInstallationRoutes } from './app-installations';
import { licenseRoutes } from './licenses';
import { tenantRegistrationRoutes } from './tenant-registration';

/** Registers shared-secret login, session, and tenant administration endpoints. */
export function sharedSecretRoutes(
  provider: SharedSecretTenant,
  pqs: Pool,
  ledger: LedgerConnection,
  registry?: RenewalRegistry,
) {
  /** Holds the provider and the tenants registered through the admin API. */
  const tenants = [provider];
  const sessions = new Sessions<string>();

  /** Matches login names case-insensitively and preserves the registered spelling in the session. */
  function registeredUsername(input: string) {
    const normalized = input.trim().toLowerCase();
    for (const tenant of tenants) {
      const match = tenant.users.find((name) => name.toLowerCase() === normalized);
      if (match !== undefined) return match;
    }
  }

  /** Ends every session belonging to a user of the removed tenant. */
  function revokeTenantSessions(tenant: SharedSecretTenant) {
    sessions.revokeWhere((username) => tenant.users.includes(username));
  }

  /** Resolves an active session to its user and current tenant permissions. */
  function sessionUser(id: unknown) {
    const username = sessions.read(id);
    return username === null ? null : resolveSharedSecretUser(username, tenants);
  }

  function authenticatedParty(_request: Request, sessionId: unknown) {
    return sessionUser(sessionId)?.partyId ?? null;
  }

  /** Only the internal provider's active session can perform administrative writes. */
  function authorizeAppProvider(_request: Request, sessionId: unknown) {
    const user = sessionUser(sessionId);
    if (!user) return 401;
    return user.isAdmin && user.partyId === provider.partyId ? 200 : 403;
  }

  return new Elysia({ name: 'shared-secret' })
    .onTransform(({ set }) => {
      set.headers['cache-control'] = 'no-store';
    })
    .post(
      '/login',
      ({ body, cookie: { JSESSIONID }, redirect, request }) => {
        const form = body as Record<string, unknown> | undefined;
        const username =
          typeof form?.username === 'string' ? registeredUsername(form.username) : undefined;
        if (form?.password || !username) {
          return redirect('/login?error', 302);
        }
        const id = sessions.open(username, JSESSIONID.value);
        JSESSIONID.set({
          value: id,
          path: '/',
          httpOnly: true,
          sameSite: 'lax',
          secure: new URL(request.url).protocol === 'https:',
        });
        return redirect('/', 302);
      },
      { parse: 'urlencoded' },
    )
    .get(
      '/user',
      ({ cookie: { JSESSIONID }, status }) => {
        const user = sessionUser(JSESSIONID.value);
        if (!user) return status(401, null);
        return {
          name: user.username,
          party: user.partyId,
          roles: user.roles,
          isAdmin: user.isAdmin,
          walletUrl: user.walletUrl,
        };
      },
      { detail: { operationId: 'getAuthenticatedUser', tags: ['Auth'] } },
    )
    .use(
      appInstallationRoutes(
        pqs,
        ledger,
        provider.partyId,
        authenticatedParty,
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
    .use(tenantRegistrationRoutes(tenants, sessionUser, revokeTenantSessions))
    .post('/logout', ({ cookie: { JSESSIONID }, redirect }) => {
      sessions.invalidate(JSESSIONID.value);
      JSESSIONID.set({ value: '', path: '/', httpOnly: true, maxAge: 0 });
      return redirect('/', 302);
    });
}
