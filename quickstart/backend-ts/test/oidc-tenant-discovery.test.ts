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
    /** Serves the metadata configured for this scenario, for an issuer at any path. */
    fetch(request) {
      requests++;
      const url = new URL(request.url);
      const path = url.pathname.match(/^(\/[^/]+)\/\.well-known\/openid-configuration$/)?.[1];
      if (!path) return new Response(null, { status: 404 });
      const issuer = `${url.origin}${path}`;
      return Response.json({
        issuer,
        authorization_endpoint: metadata.authorizationEndpoint || `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        ...(publishKeys ? { jwks_uri: `${issuer}/keys` } : {}),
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
    register(overrides: object = {}) {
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

test('Two OIDC tenants with the same clientId on different issuers are created and listed', async () => {
  const fixture = await setup(true);
  try {
    fixture.publishKeys();
    const created: { clientId: string; issuerUrl: string }[] = [];
    for (const tenantId of ['TenantA', 'TenantB']) {
      const issuerUrl = `${fixture.server.url.origin}/${tenantId}`;
      const response = await fixture.register({ tenantId, issuerUrl, users: [] });
      expect(response.status).toBe(201);
      created.push((await response.json()) as (typeof created)[number]);
    }
    expect(created.map(({ clientId }) => clientId)).toEqual(['user-client', 'user-client']);
    expect(new Set(created.map(({ issuerUrl }) => issuerUrl)).size).toBe(2);
    const tenants = await fixture.list();
    expect(tenants).toContainEqual(created[0]);
    expect(tenants).toContainEqual(created[1]);
  } finally {
    await fixture.server.stop();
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
