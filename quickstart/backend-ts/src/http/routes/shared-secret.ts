import { Elysia } from 'elysia';
import type { ResolveCaller } from '../../auth/route-authorization.ts';
import { Sessions } from '../../auth/sessions.ts';
import { resolveSharedSecretUser } from '../../auth/shared-secret-user.ts';
import type { SharedSecretTenant } from '../../modules/tenants/index.ts';

import { redirectTo } from '../redirect.ts';
import { tenantRegistrationRoutes } from './tenant-registration.ts';

/** Registers shared-secret login, session, and tenant administration endpoints. */
export function createSharedSecretAuth(provider: SharedSecretTenant) {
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

  /** Resolves the caller using the same session state as login and logout. */
  const resolveCaller: ResolveCaller = ({ cookie }) => {
    const user = sessionUser(cookie.JSESSIONID.value);
    if (!user) return { kind: 'unauthenticated' };
    return {
      kind: 'party',
      party: user.partyId,
      isAdmin: user.isAdmin && user.partyId === provider.partyId,
    };
  };

  const routes = new Elysia({ name: 'shared-secret' })
    .onTransform(({ set }) => {
      set.headers['cache-control'] = 'no-store';
    })
    .post(
      '/login',
      ({ body, cookie: { JSESSIONID }, request }) => {
        const form = body as Record<string, unknown> | undefined;
        const username =
          typeof form?.username === 'string' ? registeredUsername(form.username) : undefined;
        if (form?.password || !username) {
          return redirectTo('/login?error');
        }
        const id = sessions.open(username, JSESSIONID.value);
        JSESSIONID.set({
          value: id,
          path: '/',
          httpOnly: true,
          sameSite: 'lax',
          secure: new URL(request.url).protocol === 'https:',
        });
        return redirectTo('/');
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
    .use(tenantRegistrationRoutes(tenants, resolveCaller, revokeTenantSessions))
    .post('/logout', ({ cookie: { JSESSIONID } }) => {
      sessions.invalidate(JSESSIONID.value);
      JSESSIONID.set({ value: '', path: '/', httpOnly: true, maxAge: 0 });
      return redirectTo('/');
    });

  return { routes, resolveCaller };
}
