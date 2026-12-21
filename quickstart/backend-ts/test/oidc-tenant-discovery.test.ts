import * as oidc from 'openid-client';
import { expect, test } from 'vitest';
import { initialRegistrations, oidcTenantRoutes } from '../src/http/routes/oidc-tenants.ts';
import { startServer } from './fixtures/server.ts';

const endpoint = 'http://localhost/admin/tenant-registrations';

/** Exercises registration as an authorized admin against a local discovery server. */
async function setup(allowHttp: boolean) {
  let requests = 0;
  let publishKeys = false;
  const metadata = { authorizationEndpoint: '' };
  const server = await startServer({
    /** Serves the discovery metadata configured for this scenario. */
    fetch(request) {
      requests++;
      const url = new URL(request.url);
      if (url.pathname !== '/tenant/.well-known/openid-configuration')
        return new Response(null, { status: 404 });
      return Response.json({
        issuer: `${url.origin}/tenant`,
        authorization_endpoint: metadata.authorizationEndpoint || `${url.origin}/authorize`,
        token_endpoint: `${url.origin}/token`,
        ...(publishKeys ? { jwks_uri: `${url.origin}/keys` } : {}),
      });
    },
  });
  const registrations = initialRegistrations(
    { tenantId: 'AppProvider', partyId: 'provider', internal: true },
    {
      issuer: new URL('https://provider.example'),
      clientId: 'provider-client',
    },
  );
  const app = oidcTenantRoutes(
    registrations,
    allowHttp,
    // Let the test transport reach localhost so a missing route-level check is observable.
    (issuer, clientId) =>
      oidc.discovery(issuer, clientId, undefined, oidc.None(), {
        execute: [oidc.allowInsecureRequests],
      }),
    () => ({ kind: 'party', party: 'provider', isAdmin: true }),
    () => {},
  );
  const payload = {
    tenantId: 'AppUser',
    partyId: 'user',
    clientId: 'user-client',
    issuerUrl: `${server.url.origin}/tenant`,
  };
  return {
    server,
    metadata,
    get requests() {
      return requests;
    },
    /** Repairs the provider metadata without changing the registration request. */
    publishKeys() {
      publishKeys = true;
    },
    /** Submits the default registration with any fields overridden by the scenario. */
    register(overrides: { tenantId?: string; partyId?: string; walletUrl?: string } = {}) {
      return app.handle(
        new Request(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...payload, ...overrides }),
        }),
      );
    },
    /** Lists tenants visible to the administrator after each registration attempt. */
    async list() {
      const response = await app.handle(new Request(endpoint));
      expect(response.status).toBe(200);
      return response.json();
    },
  };
}

test('OIDC rejects padded IDs before discovery and accepts corrected IDs', async () => {
  const fixture = await setup(true);
  try {
    fixture.publishKeys();
    const before = await fixture.list();
    for (const invalid of [{ tenantId: 'AppUser ' }, { partyId: ' user' }]) {
      expect((await fixture.register(invalid)).status).toBe(400);
      expect(await fixture.list()).toEqual(before);
    }
    expect(fixture.requests).toBe(0);
    expect((await fixture.register()).status).toBe(201);
  } finally {
    await fixture.server.stop();
  }
});

/** Verifies malformed wallets cannot trigger discovery or publish a tenant. */
test('OIDC registration rejects invalid wallet URLs before discovery', async () => {
  /** Isolates provider requests and registrations for this validation scenario. */
  const fixture = await setup(true);
  try {
    /** Exercises malformed URLs, unsupported schemes, and relative paths. */
    for (const walletUrl of [
      'https://wallet.example/has space',
      'https://wallet.example/<path>',
      'https://wallet.example/%ZZ',
      'javascript:',
      '/allocations',
    ]) {
      /** Captures the HTTP rejection before provider discovery can begin. */
      const response = await fixture.register({ walletUrl });
      expect(response.status).toBe(400);
      expect(response.headers.get('content-type')).toContain('application/problem+json');
      expect(await response.json()).toEqual({ message: 'Invalid wallet URL' });
    }
    expect(fixture.requests).toBe(0);
    expect(await fixture.list()).toEqual([expect.objectContaining({ tenantId: 'AppProvider' })]);
  } finally {
    await fixture.server.stop();
  }
});

test('An HTTP issuer is rejected before discovery when HTTP is disabled', async () => {
  const fixture = await setup(false);
  try {
    const response = await fixture.register();
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ message: 'Invalid issuer URL' });
    expect(fixture.requests).toBe(0);
    expect(await fixture.list()).toEqual([expect.objectContaining({ tenantId: 'AppProvider' })]);
  } finally {
    await fixture.server.stop();
  }
});

test('Discovery without jwks_uri leaves the tenant available for an identical retry', async () => {
  const fixture = await setup(true);
  try {
    const rejected = await fixture.register();
    expect(rejected.status).toBe(500);
    expect(await rejected.json()).toEqual({ message: 'Internal Server Error' });
    expect(fixture.requests).toBe(1);
    expect(await fixture.list()).toEqual([expect.objectContaining({ tenantId: 'AppProvider' })]);

    fixture.publishKeys();
    expect((await fixture.register()).status).toBe(201);
    const tenants = await fixture.list();
    expect(tenants).toHaveLength(2);
    expect(tenants).toContainEqual(
      expect.objectContaining({ tenantId: 'AppUser', clientId: 'user-client' }),
    );
  } finally {
    await fixture.server.stop();
  }
});

/** Client and issuer fields shared by an OIDC create response and its list entry. */
type CreatedOidcTenant = {
  clientId: string;
  issuerUrl: string;
};

/** Registers two tenants that share a client id on different issuers and keeps both in the list. */
test('Two OIDC tenants with the same clientId on different issuers are created and listed', async () => {
  /** Serves discovery for two issuers on one local HTTP server. */
  const server = await startServer({
    /** Returns metadata whose issuer matches the path used in the registration. */
    fetch(request) {
      const url = new URL(request.url);
      const issuerPath = url.pathname.match(/^(\/[^/]+)\/\.well-known\/openid-configuration$/);
      if (!issuerPath) return new Response(null, { status: 404 });
      const issuer = `${url.origin}${issuerPath[1]}`;
      return Response.json({
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/keys`,
      });
    },
  });
  /** Holds the built-in provider plus tenants created by this test. */
  const registrations = initialRegistrations(
    { tenantId: 'AppProvider', partyId: 'provider', internal: true },
    { issuer: new URL('https://provider.example'), clientId: 'provider-client' },
  );
  /** Exposes the admin registration routes with HTTP discovery enabled. */
  const app = oidcTenantRoutes(
    registrations,
    true,
    (issuer, clientId) =>
      oidc.discovery(issuer, clientId, undefined, oidc.None(), {
        execute: [oidc.allowInsecureRequests],
      }),
    () => ({ kind: 'party', party: 'provider', isAdmin: true }),
    () => {},
  );
  /** Identifies the client both tenants are allowed to share. */
  const clientId = 'shared-client';
  /** Builds the registration that the Tenants form sends for one issuer. */
  const payload = (tenantId: string, issuerPath: string) => ({
    tenantId,
    partyId: `${tenantId}-party`,
    clientId,
    issuerUrl: `${server.url.origin}${issuerPath}`,
    users: [],
  });
  try {
    /** Submits one tenant registration and returns its JSON body. */
    const register = async (body: ReturnType<typeof payload>): Promise<CreatedOidcTenant> => {
      const response = await app.handle(
        new Request(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      );
      expect(response.status).toBe(201);
      return (await response.json()) as CreatedOidcTenant;
    };
    /** Creates both tenants before reading the list a reload would fetch. */
    const created = [
      await register(payload('TenantA', '/issuer-a')),
      await register(payload('TenantB', '/issuer-b')),
    ];
    expect(created.map((tenant) => tenant.clientId)).toEqual([clientId, clientId]);
    expect(new Set(created.map((tenant) => tenant.issuerUrl)).size).toBe(2);
    /** Reads the directory after both creations. */
    const listed = await app.handle(new Request(endpoint));
    expect(listed.status).toBe(200);
    const tenants = await listed.json();
    expect(tenants).toContainEqual(created[0]);
    expect(tenants).toContainEqual(created[1]);
  } finally {
    await server.stop();
  }
});

test('A relative authorization_endpoint rejects registration and allows a corrected retry', async () => {
  const fixture = await setup(true);
  try {
    fixture.publishKeys();
    fixture.metadata.authorizationEndpoint = '/authorize';
    const before = await fixture.list();
    const first = await fixture.register();
    const afterFirst = await fixture.list();

    // Repair only discovery metadata and retry the identical registration.
    fixture.metadata.authorizationEndpoint = `${fixture.server.url.origin}/authorize`;
    const retry = await fixture.register();
    expect({ first: first.status, tenants: afterFirst, retry: retry.status }).toEqual({
      first: 500,
      tenants: before,
      retry: 201,
    });
    expect(await fixture.list()).toHaveLength(2);
  } finally {
    await fixture.server.stop();
  }
});
