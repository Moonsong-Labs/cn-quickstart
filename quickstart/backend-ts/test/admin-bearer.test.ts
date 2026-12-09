import { type CryptoKey, exportJWK, generateKeyPair, type JWTPayload, SignJWT } from 'jose';
import { expect, test } from 'vitest';
import { createApp } from '../src/app.ts';
import { createAdminBearerVerifier } from '../src/auth/admin-bearer.ts';
import { readApplicationConfig } from '../src/config/application.ts';
import { appDependencies } from './fixtures/dependencies.ts';
import { startServer } from './fixtures/server.ts';

/** Matches the audience and client used by LocalNet onboarding. */
const onboardingBearer = {
  audience: 'https://canton.network.global',
  clientId: 'app-provider-validator',
};

test('Tenant administration accepts only a valid bearer for the configured audience and client', async () => {
  const trusted = await generateKeyPair('RS256');
  const other = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(trusted.publicKey)), kid: 'active', alg: 'RS256' };
  let requests = 0;
  let tenantAvailable = false;
  const server = await startServer({
    /** Publishes only the trusted signing key at the discovered JWKS endpoint. */
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === '/app-user/.well-known/openid-configuration') {
        if (!tenantAvailable) return new Response(null, { status: 503 });
        return Response.json({
          issuer: `${url.origin}/app-user`,
          authorization_endpoint: `${url.origin}/authorize`,
          token_endpoint: `${url.origin}/token`,
          jwks_uri: `${url.origin}/keys`,
        });
      }
      if (url.pathname === '/issuer/.well-known/openid-configuration')
        return Response.json({ issuer: `${url.origin}/issuer`, jwks_uri: `${url.origin}/keys` });
      if (url.pathname !== '/keys') return new Response(null, { status: 404 });
      requests++;
      return Response.json({ keys: [jwk] });
    },
  });
  try {
    const issuer = `${server.url.origin}/issuer`;
    const { appProvider } = readApplicationConfig({ APP_PROVIDER_PARTY: 'provider::test' });
    const verify = createAdminBearerVerifier(
      { issuer, jwks_uri: `${server.url.origin}/keys` },
      appProvider,
      onboardingBearer,
    );
    const now = Math.floor(Date.now() / 1000);
    /** Signs a short-lived access token; identity always comes from backend configuration. */
    const bearer = async (claims: JWTPayload = {}, key = trusted.privateKey) =>
      `Bearer ${await new SignJWT({
        iss: issuer,
        aud: onboardingBearer.audience,
        azp: onboardingBearer.clientId,
        exp: now + 300,
        party_id: 'ignored',
        ...claims,
      })
        .setProtectedHeader({ alg: 'RS256', kid: 'active' })
        .sign(key)}`;
    for (const header of [null, 'Basic abc', 'Bearer malformed'])
      expect(await verify(header)).toBeNull();
    expect(requests).toBe(0);
    expect(await verify(await bearer())).toEqual({
      tenantId: 'AppProvider',
      partyId: 'provider::test',
      isAdmin: true,
    });
    for (const token of [
      await bearer({ iss: `${issuer}/other` }),
      await bearer({ exp: now - 120 }),
      await bearer({ nbf: now + 120 }),
      await bearer({}, other.privateKey),
    ]) {
      expect(await verify(token)).toBeNull();
    }
    expect(requests).toBe(1);

    // The onboarding client can list registrations before any browser has logged in.
    const application = readApplicationConfig({
      AUTH_MODE: 'oauth2',
      APP_PROVIDER_PARTY: 'provider::test',
      AUTH_APP_PROVIDER_BACKEND_OIDC_CLIENT_ID: 'web',
      AUTH_APP_PROVIDER_ISSUER_URL: issuer,
      LEDGER_OAUTH_ALLOW_HTTP: 'true',
    });
    const app = createApp({ ...appDependencies, application });
    /** Calls the administrative endpoint without a browser session. */
    const list = (headers: Record<string, string>) =>
      app.handle(new Request('http://localhost/admin/tenant-registrations', { headers }));
    expect((await list({})).status).toBe(401);
    expect((await list({ authorization: await bearer({}, other.privateKey) })).status).toBe(401);
    for (const claims of [
      { aud: 'different-api' },
      { aud: undefined },
      { azp: 'web' },
      { azp: undefined },
    ]) {
      expect((await list({ authorization: await bearer(claims) })).status).toBe(401);
    }
    const registered = await list({ authorization: await bearer() });
    expect(registered.status).toBe(200);
    expect(await registered.json()).toEqual([
      {
        tenantId: 'AppProvider',
        partyId: 'provider::test',
        internal: true,
        walletUrl: null,
        users: null,
        clientId: 'web',
        issuerUrl: issuer,
      },
    ]);
    const authorization = await bearer();
    const tenant = {
      tenantId: 'AppUser',
      partyId: 'customer::123',
      clientId: 'browser',
      issuerUrl: `${server.url.origin}/app-user`,
      walletUrl: 'http://wallet.localhost:2000',
      internal: true,
    };
    /** Sends the onboarding JSON with a service token and no browser cookies. */
    const register = (payload: object, credential = authorization) =>
      app.handle(
        new Request('http://localhost/admin/tenant-registrations', {
          method: 'POST',
          headers: { authorization: credential, 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        }),
      );
    expect((await register(tenant, 'Bearer invalid')).status).toBe(401);
    expect((await register({ ...tenant, clientId: '' })).status).toBe(400);
    expect((await register(tenant)).status).toBe(500);
    expect(await (await list({ authorization })).json()).toHaveLength(1);

    // Retrying the same registration concurrently must publish it exactly once.
    tenantAvailable = true;
    const retries = await Promise.all([register(tenant), register(tenant)]);
    expect(retries.map((response) => response.status).sort()).toEqual([201, 409]);
    const expected = { ...tenant, internal: false, users: null };
    expect(await retries.find((response) => response.status === 201)?.json()).toEqual(expected);
    const duplicate = await register({ ...tenant, tenantId: 'Another' });
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toEqual({
      message: 'ClientId-IssuerUrl combination already exists',
    });
    const entries = await (await list({ authorization })).json();
    expect(entries).toHaveLength(2);
    expect(entries).toContainEqual(expected);

    // Both pairs generate the same login registration ID: customer-web-client.
    expect(
      (await register({ ...tenant, tenantId: 'customer-web', clientId: 'client' })).status,
    ).toBe(201);
    const collision = await register({ ...tenant, tenantId: 'customer', clientId: 'web-client' });
    expect(collision.status).toBe(409);
    expect(await collision.json()).toEqual({ message: 'RegistrationId already exists' });
    /** Deletes by tenant ID, as an administrative API client would. */
    const remove = (id: string, headers: Record<string, string>) =>
      app.handle(
        new Request(`http://localhost/admin/tenant-registrations/${id}`, {
          method: 'DELETE',
          headers,
        }),
      );
    expect((await remove('AppUser', {})).status).toBe(401);
    expect((await remove('AppProvider', { authorization })).status).toBe(403);
    const deleted = await remove('AppUser', { authorization });
    expect(deleted.status).toBe(204);
    expect(await deleted.text()).toBe('');
    const missing = await remove('AppUser', { authorization });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ message: 'No tenant found for tenantId = AppUser.' });
    const remaining = await (await list({ authorization })).json();
    expect(remaining).toHaveLength(2);
    expect(remaining).toContainEqual(expect.objectContaining({ tenantId: 'customer-web' }));
    expect(remaining).toContainEqual(expect.objectContaining({ tenantId: 'AppProvider' }));
  } finally {
    await server.stop();
  }
});

test('Administrative bearer during JWKS rotation verifies tokens without kid', async () => {
  const [previous, current, unrelated] = await Promise.all([
    generateKeyPair('RS256'),
    generateKeyPair('RS256'),
    generateKeyPair('RS256'),
  ]);
  const keys = [
    { ...(await exportJWK(previous.publicKey)), alg: 'RS256', kid: 'previous' },
    { ...(await exportJWK(current.publicKey)), alg: 'RS256', kid: 'current' },
  ];
  const server = await startServer({
    /** Publishes both signing keys during the issuer's rotation window. */
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === '/issuer/.well-known/openid-configuration')
        return Response.json({ issuer: `${url.origin}/issuer`, jwks_uri: `${url.origin}/keys` });
      if (url.pathname === '/keys') return Response.json({ keys });
      return new Response(null, { status: 404 });
    },
  });
  try {
    const issuer = `${server.url.origin}/issuer`;
    /** Uses app-specific settings to exercise overrides during key rotation. */
    const adminBearer = { audience: 'quickstart-admin-api', clientId: 'onboarding-client' };
    const application = readApplicationConfig({
      AUTH_MODE: 'oauth2',
      APP_PROVIDER_PARTY: 'provider::test',
      AUTH_APP_PROVIDER_BACKEND_OIDC_CLIENT_ID: 'web',
      AUTH_APP_PROVIDER_ISSUER_URL: issuer,
      AUTH_APP_PROVIDER_ADMIN_AUDIENCE: adminBearer.audience,
      AUTH_APP_PROVIDER_ADMIN_CLIENT_ID: adminBearer.clientId,
      LEDGER_OAUTH_ALLOW_HTTP: 'true',
    });
    const app = createApp({ ...appDependencies, application });
    const now = Math.floor(Date.now() / 1000);

    /** Lists tenants with a signed bearer and no browser session. */
    async function list(key: CryptoKey, kid?: string, claims: JWTPayload = {}) {
      const token = await new SignJWT({
        iss: issuer,
        aud: adminBearer.audience,
        azp: adminBearer.clientId,
        exp: now + 300,
        ...claims,
      })
        .setProtectedHeader(kid === undefined ? { alg: 'RS256' } : { alg: 'RS256', kid })
        .sign(key);
      const response = await app.handle(
        new Request('http://localhost/admin/tenant-registrations', {
          headers: { authorization: `Bearer ${token}` },
        }),
      );
      return response.status;
    }

    // Explicit key IDs still select only their matching key.
    expect(await list(current.privateKey, 'current')).toBe(200);
    expect(await list(previous.privateKey, 'current')).toBe(401);

    // Collect every outcome so an early failure cannot hide a skipped signature or claim check.
    expect({
      previous: await list(previous.privateKey),
      current: await list(current.privateKey),
      unrelated: await list(unrelated.privateKey),
      wrongIssuer: await list(current.privateKey, undefined, { iss: `${issuer}/other` }),
      wrongAudience: await list(current.privateKey, undefined, { aud: onboardingBearer.audience }),
      wrongClient: await list(current.privateKey, undefined, { azp: onboardingBearer.clientId }),
      expired: await list(current.privateKey, undefined, { exp: now - 300 }),
      notYetValid: await list(current.privateKey, undefined, { nbf: now + 300 }),
    }).toEqual({
      previous: 200,
      current: 200,
      unrelated: 401,
      wrongIssuer: 401,
      wrongAudience: 401,
      wrongClient: 401,
      expired: 401,
      notYetValid: 401,
    });
  } finally {
    await server.stop();
  }
});
