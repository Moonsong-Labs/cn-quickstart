import { expect, test } from 'bun:test';
import { createApp } from '../src/app';
import { appDependencies } from './fixtures/dependencies';

function setup() {
  const app = createApp(appDependencies);
  const login = async (username: string) => {
    const response = await app.handle(
      new Request('http://localhost/login', {
        method: 'POST',
        body: new URLSearchParams({ username }),
      }),
    );
    return response.headers.get('set-cookie')?.split(';')[0] ?? '';
  };
  const register = (cookie: string, data: object) =>
    app.handle(
      new Request('http://localhost/admin/tenant-registrations', {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json', authorization: 'Custom' },
        body: JSON.stringify(data),
      }),
    );
  const list = (cookie: string) =>
    app.handle(new Request('http://localhost/admin/tenant-registrations', { headers: { cookie } }));
  return { app, login, register, list };
}

test('Only admins can onboard a tenant and failed registration reserves no users or tenant ID', async () => {
  const { app, login, register } = setup();
  const tenant = {
    tenantId: 'AppUser',
    partyId: 'customer::123',
    walletUrl: 'http://wallet.localhost:2000',
    issuerUrl: '',
    clientId: '',
    internal: true,
    users: ['alice'],
  };

  // The onboarding script sends Authorization: Custom, but it needs an admin session cookie.
  expect((await register('', tenant)).status).toBe(401);
  const admin = await login('app-provider');
  const missing = await register(admin, { ...tenant, users: [] });
  expect(missing.status).toBe(400);
  expect(await missing.json()).toEqual({
    message: 'At least one User is required in shared-secret mode',
  });

  // The second username collides with app-provider. Both alice and the tenant ID must remain available for retry.
  /** Checks that a saved username conflict rejects the entire registration. */
  const duplicate = await register(admin, { ...tenant, users: ['alice', 'APP-PROVIDER'] });
  expect(duplicate.status).toBe(409);
  expect(await duplicate.json()).toEqual({ message: 'Username already exists' });
  expect(await login('alice')).toBe('');
  const created = await register(admin, tenant);
  expect(created.status).toBe(201);
  expect(await created.json()).toEqual({
    ...tenant,
    internal: false,
    clientId: null,
    issuerUrl: null,
  });
  expect((await register(admin, tenant)).status).toBe(409);

  // Even though the request asked for internal: true, alice should only have regular user access.
  const cookie = await login('alice');
  const user = await app.handle(new Request('http://localhost/user', { headers: { cookie } }));
  expect(await user.json()).toEqual({
    name: 'alice the user',
    party: tenant.partyId,
    walletUrl: tenant.walletUrl,
    roles: ['ROLE_USER'],
    isAdmin: false,
  });
  expect((await register(cookie, { ...tenant, tenantId: 'other' })).status).toBe(403);
});

test('Only admins can list the configured provider and registered tenants', async () => {
  const { login, register, list } = setup();
  expect((await list('')).status).toBe(401);
  const admin = await login('app-provider');
  const provider = {
    tenantId: 'AppProvider',
    partyId: 'test-provider',
    internal: true,
    users: ['app-provider'],
    walletUrl: null,
    issuerUrl: null,
    clientId: null,
  };

  // Only the configured provider exists before onboarding.
  const initial = await list(admin);
  expect(initial.status).toBe(200);
  expect(initial.headers.get('cache-control')).toBe('no-store');
  expect(await initial.json()).toEqual([provider]);

  const tenant = {
    tenantId: 'AppUser',
    partyId: 'customer::123',
    walletUrl: 'http://wallet.localhost:2000',
    users: ['alice', 'bob'],
  };
  expect((await register(admin, tenant)).status).toBe(201);
  const response = await list(admin);
  expect(response.status).toBe(200);
  const registrations = await response.json();
  expect(registrations).toHaveLength(2);
  expect(registrations).toContainEqual(provider);
  expect(registrations).toContainEqual({
    ...tenant,
    internal: false,
    issuerUrl: null,
    clientId: null,
  });

  // A registered user can sign in but cannot see the tenant directory.
  expect((await list(await login('alice'))).status).toBe(403);
});

test('Deleting an external tenant revokes every session even after re-registration', async () => {
  const { app, login, register, list } = setup();
  const remove = (cookie: string, id: string) =>
    app.handle(
      new Request(`http://localhost/admin/tenant-registrations/${id}`, {
        method: 'DELETE',
        headers: { cookie },
      }),
    );
  const user = (cookie: string) =>
    app.handle(new Request('http://localhost/user', { headers: { cookie } }));
  const tenant = { tenantId: 'AppUser', partyId: 'customer::123', users: ['Alice', 'bob'] };
  const admin = await login('app-provider');
  expect((await register(admin, tenant)).status).toBe(201);
  const sessions = [await login('ALICE'), await login('alice'), await login('bob')];
  expect(new Set(sessions).size).toBe(3);
  expect(await (await user(sessions[0])).json()).toMatchObject({ name: 'Alice the user' });

  // Rejected deletes must leave both the provider and the external users active.
  expect((await remove('', 'AppUser')).status).toBe(401);
  expect((await remove(sessions[0], 'AppUser')).status).toBe(403);
  expect((await remove(admin, 'AppProvider')).status).toBe(403);
  for (const cookie of sessions) expect((await user(cookie)).status).toBe(200);
  expect(await login('app-provider')).not.toBe('');

  const deleted = await remove(admin, 'AppUser');
  expect(deleted.status).toBe(204);
  expect(await deleted.text()).toBe('');
  const missing = await remove(admin, 'AppUser');
  expect(missing.status).toBe(404);
  expect(await missing.json()).toEqual({ message: 'No tenant found for tenantId = AppUser.' });
  expect(await (await list(admin)).json()).toEqual([
    expect.objectContaining({ tenantId: 'AppProvider' }),
  ]);
  expect(await login('alice')).toBe('');
  for (const cookie of sessions) expect((await user(cookie)).status).toBe(401);

  // Reusing the same tenant ID and usernames requires a fresh login.
  expect((await register(admin, tenant)).status).toBe(201);
  for (const cookie of sessions) expect((await user(cookie)).status).toBe(401);
  expect((await user(await login('alice'))).status).toBe(200);
});

test.each([' Bob', 'Bob ', ' Bob '])(
  'Rejects surrounding whitespace in username "%s"',
  async (username) => {
    const { login, register, list } = setup();
    const admin = await login('app-provider');
    const tenant = { tenantId: 'AppUser', partyId: 'customer::123' };
    const before = await (await list(admin)).json();

    // One invalid username must reject the whole registration, including Alice.
    const first = await register(admin, { ...tenant, users: ['Alice', username] });
    expect(first.status).toBe(400);
    expect(await (await list(admin)).json()).toEqual(before);
    expect(await login('Alice')).toBe('');

    const retry = await register(admin, { ...tenant, users: ['Alice', 'Bob'] });
    expect(retry.status).toBe(201);
    expect(await login('Bob')).not.toBe('');
  },
);

test('An internal space is part of a single shared-secret username', async () => {
  const { app, login, register, list } = setup();
  const admin = await login('app-provider');
  const tenant = { tenantId: 'AppUser', partyId: 'customer::123', users: ['Bob Smith'] };
  expect((await register(admin, tenant)).status).toBe(201);
  expect(await (await list(admin)).json()).toContainEqual(expect.objectContaining(tenant));

  const cookie = await login('Bob Smith');
  const user = await app.handle(new Request('http://localhost/user', { headers: { cookie } }));
  expect(user.status).toBe(200);
  expect(await user.json()).toMatchObject({ name: 'Bob Smith the user', party: tenant.partyId });
  expect(await login('Bob')).toBe('');
  expect(await login('Smith')).toBe('');
});

/** Checks that malformed wallet inputs produce consistent client errors. */
test.each([
  'https://wallet.example/has space',
  'https://wallet.example/<path>',
  'https://wallet.example/%ZZ',
  'javascript:',
  '/allocations',
])('Shared-secret registration rejects invalid wallet URL %s', async (walletUrl) => {
  /** Provides an isolated application and its registration helpers. */
  const { login, register } = setup();
  /** Authenticates the administrator submitting the invalid registration. */
  const admin = await login('app-provider');
  /** Captures the rejected registration response through the HTTP endpoint. */
  const response = await register(admin, {
    tenantId: 'AppUser',
    partyId: 'customer::123',
    users: ['Alice'],
    walletUrl,
  });

  expect(response.status).toBe(400);
  expect(response.headers.get('content-type')).toContain('application/problem+json');
  expect(await response.json()).toEqual({ message: 'Invalid wallet URL' });
});

/** Verifies a duplicate within one request leaves no tenant or usable local user. */
test('Shared-secret registration rejects duplicate usernames case-insensitively within one request', async () => {
  /** Provides an isolated application and its registration helpers. */
  const { login, register, list } = setup();
  /** Authenticates the administrator submitting the invalid registration. */
  const admin = await login('app-provider');
  /** Captures saved state so the test can detect partial registration. */
  const before = await (await list(admin)).json();
  /** Captures the rejected registration response through the HTTP endpoint. */
  const response = await register(admin, {
    tenantId: 'AppUser',
    partyId: 'customer::123',
    users: ['Alice', 'ALICE'],
  });

  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ message: 'Username already exists' });
  expect(await (await list(admin)).json()).toEqual(before);
  expect(await login('alice')).toBe('');
});

/** Rejects an empty local username before registration. */
test('Shared-secret registration rejects an empty username', async () => {
  /** Provides an isolated application and its registration helpers. */
  const { login, register } = setup();
  /** Authenticates the administrator submitting the invalid registration. */
  const admin = await login('app-provider');
  /** Captures the rejected registration response through the HTTP endpoint. */
  const response = await register(admin, {
    tenantId: 'AppUser',
    partyId: 'customer::123',
    users: [''],
  });

  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ message: 'Username must not be empty' });
});

/** Rejects malformed optional issuer metadata in shared-secret mode. */
test('Shared-secret registration rejects an invalid nonempty issuer URL', async () => {
  /** Provides an isolated application and its registration helpers. */
  const { login, register } = setup();
  /** Authenticates the administrator submitting the invalid registration. */
  const admin = await login('app-provider');
  /** Captures the rejected registration response through the HTTP endpoint. */
  const response = await register(admin, {
    tenantId: 'AppUser',
    partyId: 'customer::123',
    users: ['Alice'],
    issuerUrl: 'not a URL',
  });

  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ message: 'Invalid issuer URL' });
});

/** Checks that registration, listing, and login expose the same optional wallet URL. */
test.each(['', ' ', 'https://wallet.example/pay'])(
  'Shared-secret wallet URL stays consistent for "%s"',
  async (walletUrl) => {
    /** Provides an isolated application and its HTTP helpers. */
    const { app, login, register, list } = setup();
    /** Authenticates the administrator allowed to register tenants. */
    const admin = await login('app-provider');
    /** Supplies one user whose wallet can be checked after login. */
    const tenant = {
      tenantId: 'AppUser',
      partyId: 'customer::123',
      users: ['Alice'],
      walletUrl,
    };
    /** Blank wallets are absent; configured wallets retain their original value. */
    const expected = walletUrl.trim() ? walletUrl : null;
    /** Creates the tenant through the same endpoint used by onboarding. */
    const created = await register(admin, tenant);
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ walletUrl: expected });
    expect(await (await list(admin)).json()).toContainEqual(
      expect.objectContaining({ tenantId: tenant.tenantId, walletUrl: expected }),
    );

    /** Opens the registered user's session to inspect its wallet resolution. */
    const cookie = await login('Alice');
    /** Reads the wallet URL exposed to the authenticated frontend. */
    const user = await app.handle(new Request('http://localhost/user', { headers: { cookie } }));
    expect(user.status).toBe(200);
    expect(await user.json()).toMatchObject({ walletUrl: expected });
  },
);

/** Shared-secret create and list agree on null client and issuer fields, even when the request supplies them. */
test('Shared-secret creation returns the same null client and issuer as the list', async () => {
  /** Provides an isolated application and its registration helpers. */
  const { login, register, list } = setup();
  /** Authenticates the administrator allowed to register tenants. */
  const admin = await login('app-provider');
  /** Sends a client and issuer that shared-secret mode does not store. */
  const first = {
    tenantId: 'TenantA',
    partyId: 'party-a',
    users: ['alice'],
    walletUrl: 'http://wallet.localhost:2000',
    clientId: 'shared-client',
    issuerUrl: 'https://issuer.example/realms/a',
  };
  /** Sends the empty client and issuer the Tenants form submits in shared-secret mode. */
  const second = {
    tenantId: 'TenantB',
    partyId: 'party-b',
    users: ['bob'],
    clientId: '',
    issuerUrl: '',
  };
  /** Creates the first tenant through the same endpoint the Tenants page uses. */
  const createdFirst = await register(admin, first);
  expect(createdFirst.status).toBe(201);
  /** Captures the creation body so the list can be compared with it. */
  const firstBody = await createdFirst.json();
  expect(firstBody).toEqual({
    tenantId: first.tenantId,
    partyId: first.partyId,
    users: first.users,
    walletUrl: first.walletUrl,
    internal: false,
    clientId: null,
    issuerUrl: null,
  });
  /** Creates a second tenant that would share the request's client id. */
  const createdSecond = await register(admin, second);
  expect(createdSecond.status).toBe(201);
  /** Captures the second creation body, including its null wallet. */
  const secondBody = await createdSecond.json();
  expect(secondBody).toEqual({
    tenantId: second.tenantId,
    partyId: second.partyId,
    users: second.users,
    walletUrl: null,
    internal: false,
    clientId: null,
    issuerUrl: null,
  });
  /** Reads the directory a reload would fetch. */
  const registrations = await (await list(admin)).json();
  expect(registrations).toContainEqual(firstBody);
  expect(registrations).toContainEqual(secondBody);
});

/** Invalid fields take precedence over an existing tenant ID without changing saved registrations. */
test('Shared-secret validates input before reporting a tenant ID conflict', async () => {
  /** Uses isolated registrations and HTTP helpers for this scenario. */
  const { login, register, list } = setup();
  /** Authenticates the administrator submitting the registration requests. */
  const admin = await login('app-provider');
  /** Targets the existing provider with an otherwise valid external registration. */
  const tenant = { tenantId: 'AppProvider', partyId: 'customer::123', users: ['Alice'] };
  /** Captures the registrations before all rejected requests. */
  const before = await (await list(admin)).json();
  /** An empty user list must report the actionable input error first. */
  const missingUsers = await register(admin, { ...tenant, users: [] });
  expect(missingUsers.status).toBe(400);
  expect(await missingUsers.json()).toEqual({
    message: 'At least one User is required in shared-secret mode',
  });
  /** A malformed optional issuer must also be validated before the ID conflict. */
  const invalidIssuer = await register(admin, { ...tenant, issuerUrl: 'not a URL' });
  expect(invalidIssuer.status).toBe(400);
  expect(await invalidIssuer.json()).toEqual({ message: 'Invalid issuer URL' });
  /** Valid input still reports the existing tenant ID as a conflict. */
  const duplicate = await register(admin, tenant);
  expect(duplicate.status).toBe(409);
  expect(await duplicate.json()).toEqual({ message: 'TenantId already exists' });
  expect(await (await list(admin)).json()).toEqual(before);
  expect(await login('Alice')).toBe('');
});
