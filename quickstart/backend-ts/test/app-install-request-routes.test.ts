import { expect, test } from 'vitest';
import { sharedSecretApp, stubPool } from './fixtures/app.ts';
import { captureLogs } from './fixtures/logs.ts';

/** Builds an app that uses real shared-secret sessions and a stubbed PQS query. */
function setup(rows: object[]) {
  const { pool, query } = stubPool(rows);
  return { ...sharedSecretApp('provider-party', { pqs: pool }), query };
}

/** Builds a PQS row with the original ledger metadata field names. */
function requestRow(contractId: string, user: string, provider: string, description: string) {
  return {
    contract_id: contractId,
    payload: {
      user,
      provider,
      meta: { values: { description } },
    },
  };
}

/** Builds a PQS installation with the ledger's string-encoded license count. */
function installRow(
  contractId: string,
  user: string,
  provider: string,
  description: string,
  numLicensesCreated: string,
) {
  /** Provides the common contract fields and metadata in ledger format. */
  const row = requestRow(contractId, user, provider, description);
  return { ...row, payload: { ...row.payload, numLicensesCreated } };
}

test('Lists installation requests visible to the authenticated party with API metadata', async () => {
  const { app, login, register, query } = setup([
    requestRow('user-request', 'customer-party', 'provider-party', 'Customer request'),
    requestRow('provider-request', 'another-customer', 'provider-party', 'Provider request'),
    requestRow('unrelated-request', 'unrelated-party', 'another-provider', 'Hidden request'),
  ]);
  const admin = await login('app-provider');
  await register(admin, 'customer', 'customer-party');
  const response = await app.handle(
    new Request('http://localhost/app-install-requests', {
      headers: { cookie: await login('customer') },
    }),
  );

  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual([
    {
      contractId: 'user-request',
      provider: 'provider-party',
      user: 'customer-party',
      meta: { data: { description: 'Customer request' } },
    },
  ]);
  expect(query).toHaveBeenCalledTimes(1);
  expect(query).toHaveBeenCalledWith('SELECT contract_id, payload FROM active($1)', [
    'quickstart-licensing:Licensing.AppInstall:AppInstallRequest',
  ]);
});

test('Provider sees its requests while unrelated parties remain hidden', async () => {
  const { app, login } = setup([
    requestRow('provider-request', 'customer-party', 'provider-party', 'Customer request'),
    requestRow('unrelated-request', 'unrelated-party', 'another-provider', 'Hidden request'),
    requestRow('second-request', 'other-customer', 'provider-party', 'Second customer request'),
  ]);
  const admin = await login('app-provider');

  const response = await app.handle(
    new Request('http://localhost/app-install-requests', { headers: { cookie: admin } }),
  );

  expect(response.status).toBe(200);
  /** Captures the visible requests without assuming PQS provides a sort order. */
  const requests = await response.json();
  expect(requests).toHaveLength(2);
  expect(requests).toEqual(
    expect.arrayContaining([
      {
        contractId: 'provider-request',
        provider: 'provider-party',
        user: 'customer-party',
        meta: { data: { description: 'Customer request' } },
      },
      {
        contractId: 'second-request',
        provider: 'provider-party',
        user: 'other-customer',
        meta: { data: { description: 'Second customer request' } },
      },
    ]),
  );
});

test.each(['/app-install-requests', '/app-installs'])(
  'Rejects an unauthenticated request for %s without querying PQS',
  async (path) => {
    const { app, query } = setup([]);

    const response = await app.handle(new Request(`http://localhost${path}`));

    expect(response.status).toBe(401);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(query).not.toHaveBeenCalled();
  },
);

test.each(['query', 'decode'] as const)(
  'Identifies PQS %s failures without exposing the cause',
  async (pqsOperation) => {
    const { app, login, query } = setup([
      { contract_id: 'invalid-request', payload: 'private malformed payload' },
    ]);
    if (pqsOperation === 'query')
      query.mockImplementation(
        () => Promise.reject(new Error('private database details')) as never,
      );

    const cookie = await login('app-provider');
    const logs = captureLogs();
    const response = await app.handle(
      new Request('http://localhost/app-install-requests', { headers: { cookie } }),
    );

    expect(response.status).toBe(500);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
    expect(await response.json()).toEqual({ message: 'Internal Server Error' });
    expect(logs()).toEqual([
      expect.objectContaining({
        level: 'ERROR',
        message: 'Listing installation requests failed',
        errorName: 'PqsContractError',
        pqsOperation,
      }),
    ]);
    expect(JSON.stringify(logs())).not.toContain('private');
  },
);

test('Lists only the installations visible to each party with their exact license counts', async () => {
  /** Mixes provider-owned, customer-visible and unrelated active installations. */
  const { app, login, register, query } = setup([
    installRow('new-install', 'customer-party', 'provider-party', 'New install', '0'),
    installRow('used-install', 'customer-party', 'other-provider', 'Used install', '3'),
    installRow('large-install', 'other-customer', 'provider-party', 'Large install', '2147483648'),
    installRow(
      'hidden-install',
      'other-customer',
      'other-provider',
      'Hidden install',
      '9007199254740993',
    ),
  ]);
  /** Registers a non-admin customer with a party different from the provider. */
  const providerCookie = await login('app-provider');
  await register(providerCookie, 'customer', 'customer-party');

  /** Calls the listing endpoint using a real authenticated session. */
  async function list(cookie: string) {
    /** Reads the response issued to the current session. */
    const response = await app.handle(
      new Request('http://localhost/app-installs', { headers: { cookie } }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    return response.json();
  }

  /** The customer and provider can both see this installation. */
  const newInstall = {
    contractId: 'new-install',
    user: 'customer-party',
    provider: 'provider-party',
    meta: { data: { description: 'New install' } },
    numLicensesCreated: 0,
    licenseNum: null,
  };
  /** The customer sees its installations regardless of provider. */
  const userInstalls = await list(await login('customer'));
  expect(userInstalls).toHaveLength(2);
  expect(userInstalls).toEqual(
    expect.arrayContaining([
      newInstall,
      {
        contractId: 'used-install',
        user: 'customer-party',
        provider: 'other-provider',
        meta: { data: { description: 'Used install' } },
        numLicensesCreated: 3,
        licenseNum: null,
      },
    ]),
  );

  /** The provider sees its installations regardless of customer. */
  const providerInstalls = await list(providerCookie);
  expect(providerInstalls).toHaveLength(2);
  expect(providerInstalls).toEqual(
    expect.arrayContaining([
      newInstall,
      {
        contractId: 'large-install',
        user: 'other-customer',
        provider: 'provider-party',
        meta: { data: { description: 'Large install' } },
        numLicensesCreated: 2147483648,
        licenseNum: null,
      },
    ]),
  );
  expect(query).toHaveBeenCalledTimes(2);
  expect(query).toHaveBeenCalledWith('SELECT contract_id, payload FROM active($1)', [
    'quickstart-licensing:Licensing.AppInstall:AppInstall',
  ]);
});

test('Returns a sanitized error when a visible license count cannot be represented exactly', async () => {
  /** Supplies an Int64 that would round if converted to an unchecked JavaScript number. */
  const { app, login } = setup([
    installRow(
      'large-install',
      'customer-party',
      'provider-party',
      'Large install',
      '9007199254740993',
    ),
  ]);
  /** Requests the installation as a party that can see its count. */
  const response = await app.handle(
    new Request('http://localhost/app-installs', {
      headers: { cookie: await login('app-provider') },
    }),
  );
  expect(response.status).toBe(500);
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual({ message: 'Internal Server Error' });
});
