import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { SignJWT } from 'jose';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { createApp } from '../src/app.ts';
import { readApplicationConfig } from '../src/config/application.ts';
import { appDependencies } from './fixtures/dependencies.ts';
import { startServer, type TestServer } from './fixtures/server.ts';

describe('OIDC callbacks and tenant permissions', () => {
  const trusted = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicKey = {
    ...trusted.publicKey.export({ format: 'jwk' }),
    kid: 'provider',
    alg: 'RS256',
  };
  const codes = new Map<
    string,
    {
      nonce: string;
      challenge: string;
      wrongKey: boolean;
      sharedIssuerClient?: boolean;
      tenantId?: string;
    }
  >();
  let exchanges = 0;
  let tokenEndpointUnavailable = false;
  let advertiseLogout = false;
  let issuedIdToken = '';
  let pauseExchange: (() => Promise<void>) | undefined;
  let server: TestServer;
  beforeAll(async () => {
    server = await startServer({
      /** Serves discovery, signing keys, and the token exchange for the test provider. */
      async fetch(request) {
        const { origin, pathname } = new URL(request.url);
        const external = pathname.startsWith('/customer/');
        const issuer = external ? `${origin}/customer` : origin;
        if (pathname === new URL(`${issuer}/.well-known/openid-configuration`).pathname)
          return Response.json({
            issuer,
            authorization_endpoint: `${issuer}/authorize`,
            token_endpoint: `${issuer}/token`,
            ...(advertiseLogout ? { end_session_endpoint: `${issuer}/end-session` } : {}),
            jwks_uri: `${origin}/keys`,
          });
        if (pathname === '/keys') return Response.json({ keys: [publicKey] });
        if (pathname !== (external ? '/customer/token' : '/token'))
          return new Response(null, { status: 404 });
        if (!external) exchanges++;
        if (tokenEndpointUnavailable) return new Response('provider diagnostics', { status: 503 });
        if (external && pauseExchange) await pauseExchange();
        const form = new URLSearchParams(await request.text());
        const code = form.get('code') ?? '';
        const grant = codes.get(code);
        codes.delete(code);
        // A second browser client may use the same issuer and token endpoint as AppProvider.
        const customerClient = external || grant?.sharedIssuerClient;
        const clientId = customerClient ? 'another-client' : 'browser';
        /** Checks the exact callback for the registration that requested the grant. */
        const registrationId = customerClient ? `${grant?.tenantId}-another-client` : 'AppProvider';
        if (
          !grant ||
          form.get('client_id') !== clientId ||
          form.get('redirect_uri') !== `https://app.example/login/oauth2/code/${registrationId}` ||
          createHash('sha256')
            .update(form.get('code_verifier') ?? '')
            .digest('base64url') !== grant.challenge
        )
          return Response.json({ error: 'invalid_grant' }, { status: 400 });
        const now = Math.floor(Date.now() / 1000);
        const payload = [
          { alg: 'RS256', kid: 'provider' },
          {
            iss: issuer,
            aud: clientId,
            sub: 'alice',
            name: 'Alice',
            iat: now,
            exp: now + 60,
            nonce: grant.nonce,
            party_id: 'test-party',
          },
        ]
          .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
          .join('.');
        const signature = sign(
          'RSA-SHA256',
          Buffer.from(payload),
          grant.wrongKey ? other.privateKey : trusted.privateKey,
        );
        issuedIdToken = `${payload}.${signature.toString('base64url')}`;
        return Response.json({
          token_type: 'Bearer',
          access_token: 'test-access',
          id_token: issuedIdToken,
        });
      },
    });
  });
  afterAll(() => server.stop());
  /** Builds the app with the AppProvider registration on the test provider. */
  const createOidcApp = (testMode = 'off', pqs = appDependencies.pqs) =>
    createApp({
      ...appDependencies,
      pqs,
      application: readApplicationConfig({
        AUTH_MODE: 'oauth2',
        APP_PROVIDER_PARTY: 'configured-party',
        AUTH_APP_PROVIDER_ISSUER_URL: server.url.origin,
        AUTH_APP_PROVIDER_BACKEND_OIDC_CLIENT_ID: 'browser',
        OIDC_PUBLIC_ORIGIN: 'https://app.example',
        LEDGER_OAUTH_ALLOW_HTTP: 'true',
        TEST_MODE: testMode,
      }),
    });
  for (const scenario of [
    'success',
    'profile',
    'shared-issuer',
    'reserved-tenant-id',
    'state',
    'nonce',
    'signature',
    'pkce',
    'missing-cookie',
    'provider-unavailable',
  ]) {
    test(scenario, async () => {
      tokenEndpointUnavailable = scenario === 'provider-unavailable';
      advertiseLogout = scenario === 'success';
      /** Supplies one active request per effective party without a database connection. */
      const pqs = new Pool();
      /** Tracks whether a request reaches the database boundary. */
      const query = vi.spyOn(pqs, 'query').mockResolvedValue({
        rows: ['configured-party', 'test-party', 'customer'].map((party) => ({
          contract_id: party,
          payload: { provider: 'other-provider', user: party, meta: { values: {} } },
        })),
      } as never);
      const app = createOidcApp(scenario === 'profile' ? 'on' : 'off', pqs);
      /** Sends a browser request through the app with the cookie from the previous step. */
      const get = (path: string, cookie = '') =>
        app.handle(new Request(`http://internal${path}`, { headers: { cookie } }));
      const login = await get('/oauth2/authorization/AppProvider');
      const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
      const params = new URL(login.headers.get('location') ?? '').searchParams;
      const code = crypto.randomUUID();
      codes.set(code, {
        nonce: scenario === 'nonce' ? 'wrong' : (params.get('nonce') ?? ''),
        challenge: scenario === 'pkce' ? 'wrong' : (params.get('code_challenge') ?? ''),
        wrongKey: scenario === 'signature',
      });
      const callback = `/login/oauth2/code/AppProvider?${new URLSearchParams({ code, state: scenario === 'state' ? 'wrong' : (params.get('state') ?? '') })}`;
      const before = exchanges;
      const response = await get(callback, scenario === 'missing-cookie' ? '' : cookie);
      expect(response.status).toBe(tokenEndpointUnavailable ? 500 : 302);
      const session = response.headers
        .getSetCookie()
        .find((header) => header.startsWith('JSESSIONID='))
        ?.split(';')[0];
      if (['success', 'profile', 'shared-issuer', 'reserved-tenant-id'].includes(scenario)) {
        expect(response.headers.get('location')).toBe('/');
        expect(session).toBeTruthy();
        const providerIdToken = issuedIdToken;
        const providerAccessToken = await new SignJWT({
          iss: server.url.origin,
          aud: 'https://canton.network.global',
          azp: 'app-provider-validator',
        })
          .setExpirationTime('5m')
          .setProtectedHeader({ alg: 'RS256', kid: 'provider' })
          .sign(trusted.privateKey);
        const party = scenario === 'profile' ? 'test-party' : 'configured-party';
        const user = await get('/user', session);
        expect(user.status).toBe(200);
        expect(user.headers.get('cache-control')).toBe('no-store');
        // Test profile signs in as party_id, which is not the AppProvider party.
        expect(await user.json()).toEqual({
          name: 'Alice',
          party,
          isAdmin: scenario !== 'profile',
          roles:
            scenario === 'profile' ? ['AppProvider', party] : ['ROLE_ADMIN', 'AppProvider', party],
          walletUrl: null,
        });

        /** Reads requests using the current OIDC browser session. */
        const requests = await get('/app-install-requests', session);
        expect(requests.status).toBe(200);
        expect(await requests.json()).toEqual([
          { contractId: party, provider: 'other-provider', user: party, meta: { data: {} } },
        ]);
        /** A trusted bearer maps to the configured AppProvider instead of using the browser party. */
        const bearerRequests = await app.handle(
          new Request('http://internal/app-install-requests', {
            headers: { authorization: `Bearer ${providerAccessToken}`, cookie: session ?? '' },
          }),
        );
        expect(bearerRequests.status).toBe(200);
        expect(await bearerRequests.json()).toEqual([
          {
            contractId: 'configured-party',
            provider: 'other-provider',
            user: 'configured-party',
            meta: { data: {} },
          },
        ]);

        if (scenario === 'success') {
          query.mockClear();
          /** Confirms an invalid explicit bearer cannot fall back to the working browser session. */
          const deniedList = await app.handle(
            new Request('http://internal/app-install-requests', {
              headers: { cookie: session ?? '', authorization: 'Bearer invalid' },
            }),
          );
          expect(deniedList.status).toBe(401);
          expect(query).not.toHaveBeenCalled();

          query.mockResolvedValueOnce({ rows: [] } as never);
          const bearerLicenses = await app.handle(
            new Request('http://internal/licenses', {
              headers: { authorization: `Bearer ${providerAccessToken}` },
            }),
          );
          expect(bearerLicenses.status).toBe(200);
          expect(await bearerLicenses.json()).toEqual([]);
          expect(query).toHaveBeenLastCalledWith(expect.any(String), [
            expect.any(String),
            expect.any(String),
            expect.any(String),
            expect.any(String),
            'configured-party',
          ]);
        }

        // The browser session grants admin access, but cannot rescue an invalid bearer.
        const path = '/admin/tenant-registrations';
        const listed = await get(path, session);
        expect(listed.status).toBe(scenario === 'profile' ? 403 : 200);
        expect(listed.headers.get('cache-control')).toBe('no-store');
        if (scenario !== 'profile')
          expect(await listed.json()).toEqual([
            {
              tenantId: 'AppProvider',
              partyId: 'configured-party',
              internal: true,
              clientId: 'browser',
              issuerUrl: server.url.href,
              walletUrl: null,
              users: null,
            },
          ]);
        const denied = await app.handle(
          new Request(`http://internal${path}`, {
            headers: { cookie: session ?? '', authorization: 'Bearer invalid' },
          }),
        );
        expect(denied.status).toBe(401);
        const xsrf = response.headers
          .getSetCookie()
          .find((header) => header.startsWith('XSRF-TOKEN='));
        expect(xsrf).toBeTruthy();
        expect(xsrf).not.toContain('HttpOnly');
        const csrfCookie = xsrf?.split(';')[0] ?? '';
        const token = csrfCookie.slice('XSRF-TOKEN='.length);
        if (scenario === 'success') {
          const browser = { cookie: `${session}; ${csrfCookie}` };
          const authorizedHeaders: Record<string, string>[] = [
            { ...browser, 'x-xsrf-token': token },
            { authorization: `Bearer ${providerAccessToken}` },
          ];
          for (const [path, body] of [
            [
              '/licenses/missing:renew',
              {
                licenseFeeCc: 1,
                licenseExtensionDuration: 'P1D',
                settleBeforeDuration: 'PT1H',
                description: '',
              },
            ],
            [
              '/licenses/missing:complete-renewal',
              { renewalRequestContractId: 'missing', allocationContractId: 'allocation' },
            ],
            ['/license-renewal-requests/missing:withdraw', undefined],
          ] as const) {
            const mutate = (headers: Record<string, string>) =>
              app.handle(
                new Request(`http://internal${path}?commandId=renewal-action`, {
                  method: 'POST',
                  headers: body ? { 'content-type': 'application/json', ...headers } : headers,
                  body: JSON.stringify(body),
                }),
              );
            query.mockClear();
            expect((await mutate(browser)).status).toBe(403);
            expect(
              (await mutate({ ...browser, 'x-xsrf-token': token, authorization: 'Bearer invalid' }))
                .status,
            ).toBe(401);
            expect(query).not.toHaveBeenCalled();
            for (const headers of authorizedHeaders) {
              query.mockResolvedValueOnce({ rows: [] } as never);
              expect((await mutate(headers)).status).toBe(404);
            }
            expect(query).toHaveBeenCalledTimes(2);
          }
        }
        /** Reproduces the frontend's empty JSON POST with the browser cookies. */
        const logout = (cookie: string, csrf?: string) =>
          app.handle(
            new Request('http://internal/logout', {
              method: 'POST',
              headers: {
                cookie,
                'content-type': 'application/json',
                ...(csrf ? { 'X-XSRF-TOKEN': csrf } : {}),
              },
            }),
          );
        const cookies = `${session}; ${csrfCookie}`;
        if (scenario === 'success') {
          for (const { path, body } of [
            { path: '/app-install-requests/missing:accept', body: { installMeta: {}, meta: {} } },
            { path: '/app-install-requests/missing:reject', body: { meta: {} } },
            { path: '/app-installs/missing:create-license', body: { params: {} } },
          ]) {
            /** Exercises the authorization gate before a request reaches the participant. */
            function mutate(headers: Record<string, string>) {
              return app.handle(
                new Request(`http://internal${path}?commandId=action-test`, {
                  method: 'POST',
                  headers: { 'content-type': 'application/json', ...headers },
                  body: JSON.stringify(body),
                }),
              );
            }

            query.mockClear();
            expect((await mutate({ cookie: cookies })).status).toBe(403);
            expect((await mutate({ cookie: cookies, 'X-XSRF-TOKEN': 'wrong' })).status).toBe(403);
            expect(
              (
                await mutate({
                  cookie: cookies,
                  'X-XSRF-TOKEN': token,
                  authorization: 'Bearer invalid',
                })
              ).status,
            ).toBe(401);
            expect(query).not.toHaveBeenCalled();

            // For both credential types, reaching PQS with a missing contract gives a 404.
            query.mockResolvedValueOnce({ rows: [] } as never);
            expect((await mutate({ cookie: cookies, 'X-XSRF-TOKEN': token })).status).toBe(404);
            query.mockResolvedValueOnce({ rows: [] } as never);
            expect((await mutate({ authorization: `Bearer ${providerAccessToken}` })).status).toBe(
              404,
            );
            expect(query).toHaveBeenCalledTimes(2);
          }
        }
        /** Exercises a tenant ID that collides with the reserved administrator role. */
        const customerTenantId = scenario === 'reserved-tenant-id' ? 'ROLE_ADMIN' : 'AppUser';
        const customerIssuer =
          scenario === 'shared-issuer' ? server.url.origin : `${server.url.origin}/customer`;
        /** Registers a tenant using the browser cookies and optional CSRF header. */
        const register = (
          csrf?: string,
          cookie = cookies,
          tenantId = customerTenantId,
          clientId = 'another-client',
        ) =>
          app.handle(
            new Request('http://internal/admin/tenant-registrations', {
              method: 'POST',
              headers: {
                cookie,
                'content-type': 'application/json',
                ...(csrf ? { 'X-XSRF-TOKEN': csrf } : {}),
              },
              body: JSON.stringify({
                tenantId,
                partyId: 'customer',
                clientId,
                issuerUrl: customerIssuer,
                walletUrl: 'https://customer-wallet.example',
              }),
            }),
          );
        expect((await register()).status).toBe(403);
        expect((await register('wrong')).status).toBe(403);
        expect((await register(token)).status).toBe(scenario === 'profile' ? 403 : 201);
        if (scenario !== 'profile') {
          const links = await (await get('/login-links')).json();
          /** Targets the login link published for the newly created tenant. */
          const path = `/oauth2/authorization/${customerTenantId}-another-client`;
          expect(links).toContainEqual({ name: customerTenantId, url: path });
          /** Starts a fresh AppUser login and issues a code bound to its PKCE challenge. */
          async function startCustomer() {
            const start = await get(path);
            const url = new URL(start.headers.get('location') ?? '');
            expect(url.origin + url.pathname).toBe(`${customerIssuer}/authorize`);
            expect(url.searchParams.get('client_id')).toBe('another-client');
            const code = crypto.randomUUID();
            codes.set(code, {
              nonce: url.searchParams.get('nonce') ?? '',
              challenge: url.searchParams.get('code_challenge') ?? '',
              wrongKey: false,
              sharedIssuerClient: scenario === 'shared-issuer',
              tenantId: customerTenantId,
            });
            return {
              cookie: (start.headers.get('set-cookie') ?? '').split(';')[0],
              query: new URLSearchParams({ code, state: url.searchParams.get('state') ?? '' }),
            };
          }
          // A customer attempt cannot complete on the provider's callback.
          const mixed = await startCustomer();
          expect(
            (await get(`/login/oauth2/code/AppProvider?${mixed.query}`, mixed.cookie)).headers.get(
              'location',
            ),
          ).toBe('/login?error');
          const customer = await startCustomer();
          const done = await get(
            `/login/oauth2/code/${customerTenantId}-another-client?${customer.query}`,
            customer.cookie,
          );
          expect(done.headers.get('location')).toBe('/');
          const browserCookies = done.headers
            .getSetCookie()
            .map((h) => h.split(';')[0])
            .join('; ');
          expect(await (await get('/user', browserCookies)).json()).toEqual({
            name: 'Alice',
            party: 'customer',
            walletUrl: 'https://customer-wallet.example',
            isAdmin: false,
            roles: scenario === 'reserved-tenant-id' ? ['customer'] : ['AppUser', 'customer'],
          });
          if (scenario === 'success') {
            query.mockResolvedValueOnce({
              rows: [
                {
                  contract_id: 'customer-install',
                  payload: {
                    provider: 'configured-party',
                    user: 'customer',
                    meta: { values: {} },
                    numLicensesCreated: '2',
                  },
                },
              ],
            } as never);
            /** Lists installations through the external tenant's OIDC session. */
            const installs = await get('/app-installs', browserCookies);
            expect(installs.status).toBe(200);
            expect(await installs.json()).toEqual([
              {
                contractId: 'customer-install',
                provider: 'configured-party',
                user: 'customer',
                meta: { data: {} },
                numLicensesCreated: 2,
                licenseNum: null,
              },
            ]);

            query.mockResolvedValueOnce({ rows: [] } as never);
            const licenses = await get('/licenses', browserCookies);
            expect(licenses.status).toBe(200);
            expect(await licenses.json()).toEqual([]);
            expect(query).toHaveBeenLastCalledWith(expect.any(String), [
              expect.any(String),
              expect.any(String),
              expect.any(String),
              expect.any(String),
              'customer',
            ]);
          }
          expect(await (await get('/app-install-requests', browserCookies)).json()).toEqual([
            {
              contractId: 'customer',
              provider: 'other-provider',
              user: 'customer',
              meta: { data: {} },
            },
          ]);
          const customerCsrf = done.headers
            .getSetCookie()
            .find((h) => h.startsWith('XSRF-TOKEN='))
            ?.split(';')[0]
            .slice('XSRF-TOKEN='.length);
          if (scenario === 'success') {
            query.mockClear();
            const forbiddenRenewal = await app.handle(
              new Request('http://internal/licenses/missing:renew?commandId=renew', {
                method: 'POST',
                headers: { cookie: browserCookies, 'x-xsrf-token': customerCsrf ?? '' },
              }),
            );
            expect(forbiddenRenewal.status).toBe(403);
            expect(query).not.toHaveBeenCalled();
            for (const path of ['/app-installs/missing:cancel', '/licenses/missing:expire']) {
              /** Exercises authenticated actions without submitting a ledger command. */
              function mutate(headers: Record<string, string>) {
                return app.handle(
                  new Request(`http://internal${path}?commandId=action-test`, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json', ...headers },
                    body: JSON.stringify({ meta: {} }),
                  }),
                );
              }

              query.mockClear();
              expect((await mutate({ cookie: browserCookies })).status).toBe(403);
              expect((await mutate({ cookie: browserCookies, 'X-XSRF-TOKEN': token })).status).toBe(
                403,
              );
              expect(
                (
                  await mutate({
                    cookie: browserCookies,
                    'X-XSRF-TOKEN': customerCsrf ?? '',
                    authorization: 'Bearer invalid',
                  })
                ).status,
              ).toBe(401);
              expect(query).not.toHaveBeenCalled();

              // A valid customer session or provider bearer passes auth and reaches the PQS lookup.
              query.mockResolvedValueOnce({ rows: [] } as never);
              expect(
                (await mutate({ cookie: browserCookies, 'X-XSRF-TOKEN': customerCsrf ?? '' }))
                  .status,
              ).toBe(404);
              query.mockResolvedValueOnce({ rows: [] } as never);
              expect(
                (await mutate({ authorization: `Bearer ${providerAccessToken}` })).status,
              ).toBe(404);
              expect(query).toHaveBeenCalledTimes(2);
            }
          }
          /** Returns the response to a customer callback with its original attempt cookie. */
          function finish(attempt: Awaited<ReturnType<typeof startCustomer>>) {
            return get(
              `/login/oauth2/code/${customerTenantId}-another-client?${attempt.query}`,
              attempt.cookie,
            );
          }
          /** Sends the browser's delete request with its own session and optional CSRF header. */
          function remove(cookie: string, csrf?: string) {
            return app.handle(
              new Request(`http://internal/admin/tenant-registrations/${customerTenantId}`, {
                method: 'DELETE',
                headers: { cookie, ...(csrf ? { 'X-XSRF-TOKEN': csrf } : {}) },
              }),
            );
          }
          expect(customerCsrf).toBeTruthy();
          // With a valid session and CSRF token, the customer's party still cannot administer tenants.
          const listStatus = (await get('/admin/tenant-registrations', browserCookies)).status;
          const createStatus = (
            await register(customerCsrf, browserCookies, 'NewTenant', 'new-client')
          ).status;
          const deleteStatus = (await remove(browserCookies, customerCsrf)).status;
          expect({ listStatus, createStatus, deleteStatus }).toEqual({
            listStatus: 403,
            createStatus: 403,
            deleteStatus: 403,
          });
          if (scenario !== 'success') return;
          expect((await remove(cookies)).status).toBe(403);
          expect((await remove(cookies, 'wrong')).status).toBe(403);
          const second = await finish(await startCustomer());
          expect(second.headers.get('location')).toBe('/');
          const secondCookie =
            second.headers
              .getSetCookie()
              .find((h) => h.startsWith('JSESSIONID='))
              ?.split(';')[0] ?? '';
          expect((await get('/user', secondCookie)).status).toBe(200);
          const pending = await startCustomer();
          const started = Promise.withResolvers<void>();
          const resume = Promise.withResolvers<void>();
          pauseExchange = async () => {
            started.resolve();
            await resume.promise;
          };
          const inFlight = finish(await startCustomer());
          try {
            await started.promise;
            expect((await remove(cookies, token)).status).toBe(204);
            expect(await (await get('/login-links')).json()).toEqual([
              { name: 'AppProvider', url: '/oauth2/authorization/AppProvider' },
            ]);
            expect((await get(path)).status).toBe(404);
            expect((await register(token)).status).toBe(201);
          } finally {
            pauseExchange = undefined;
            resume.resolve();
          }
          // A new registration with the same ID must not revive either callback or session.
          for (const rejected of [await inFlight, await finish(pending)]) {
            expect(rejected.headers.get('location')).toBe('/login?error');
            expect(rejected.headers.getSetCookie().some((h) => h.startsWith('JSESSIONID='))).toBe(
              false,
            );
          }
          for (const stale of [browserCookies, secondCookie])
            expect((await get('/user', stale)).status).toBe(401);
          const fresh = await finish(await startCustomer());
          expect(fresh.headers.get('location')).toBe('/');
          const freshCookies = fresh.headers
            .getSetCookie()
            .map((h) => h.split(';')[0])
            .join('; ');
          expect((await get('/user', freshCookies)).status).toBe(200);
          const freshCsrf = fresh.headers
            .getSetCookie()
            .find((h) => h.startsWith('XSRF-TOKEN='))
            ?.split(';')[0]
            .slice('XSRF-TOKEN='.length);
          const ended = await logout(freshCookies, freshCsrf);
          expect(new URL(ended.headers.get('location') ?? '').pathname).toBe(
            '/customer/end-session',
          );
          expect((await get('/user', freshCookies)).status).toBe(401);
        }

        for (const denied of [
          await logout(cookies),
          await logout(cookies, 'incorrect'),
          await logout(session ?? '', token),
          await logout(`${session}; XSRF-TOKEN=other`, 'other'),
        ]) {
          expect(denied.status).toBe(403);
          expect(denied.headers.has('set-cookie')).toBe(false);
        }
        expect((await get('/user', session)).status).toBe(200);
        const ended = await logout(cookies, token);
        expect(ended.status).toBe(302);
        if (advertiseLogout) {
          const target = new URL(ended.headers.get('location') ?? '');
          expect(target.origin + target.pathname).toBe(`${server.url.origin}/end-session`);
          expect(target.searchParams.get('id_token_hint')).toBe(providerIdToken);
          expect(target.searchParams.has('post_logout_redirect_uri')).toBe(false);
        } else expect(ended.headers.get('location')).toBe('/');
        for (const name of ['JSESSIONID', 'XSRF-TOKEN']) {
          expect(
            ended.headers.getSetCookie().find((header) => header.startsWith(`${name}=`)),
          ).toContain('Max-Age=0');
        }
        expect((await get('/user', session)).status).toBe(401);
      } else {
        if (tokenEndpointUnavailable) {
          expect(response.headers.has('location')).toBe(false);
          expect(await response.json()).toEqual({ message: 'Internal Server Error' });
        } else expect(response.headers.get('location')).toBe('/login?error');
        expect(session).toBeUndefined();
        expect((await get('/user', cookie)).status).toBe(401);
      }
      expect(exchanges - before).toBe(['missing-cookie', 'state'].includes(scenario) ? 0 : 1);
      // Replaying a consumed attempt must fail before the provider is contacted.
      if (scenario !== 'missing-cookie') {
        const count = exchanges;
        expect((await get(callback, cookie)).headers.get('location')).toBe('/login?error');
        expect(exchanges).toBe(count);
      }
    });
  }

  test('logout after the session ended checks the CSRF cookie and clears both cookies', async () => {
    const app = createOidcApp();
    const logout = (headers: Record<string, string>) =>
      app.handle(new Request('http://internal/logout', { method: 'POST', headers }));
    // A cross-site form POST carries neither the SameSite=Lax cookies nor the header.
    const forged = await logout({ 'content-type': 'application/x-www-form-urlencoded' });
    expect(forged.status).toBe(403);
    expect(forged.headers.has('set-cookie')).toBe(false);
    const csrf = crypto.randomUUID();
    const ended = await logout({
      cookie: `JSESSIONID=${crypto.randomUUID()}; XSRF-TOKEN=${csrf}`,
      'content-type': 'application/json',
      'X-XSRF-TOKEN': csrf,
    });
    expect(ended.status).toBe(302);
    expect(ended.headers.get('location')).toBe('/');
    for (const name of ['JSESSIONID', 'XSRF-TOKEN']) {
      expect(
        ended.headers.getSetCookie().find((header) => header.startsWith(`${name}=`)),
      ).toContain('Max-Age=0');
    }
  });
});
