import type { JsCantonError } from '@canton-network/core-ledger-client';
import { ContractId } from '@daml/types';
import { Pool } from 'pg';
import { afterEach, expect, test, vi } from 'vitest';
import { AllocationRequest } from '../build/generated-daml-bindings/splice-api-token-allocation-request-v2-1.0.0/lib/Splice/Api/Token/AllocationRequestV2/module.js';
import { Allocation } from '../build/generated-daml-bindings/splice-api-token-allocation-v2-1.0.0/lib/Splice/Api/Token/AllocationV2/module.js';
import { createApp } from '../src/app.ts';
import { readApplicationConfig } from '../src/config/application.ts';
import {
  License,
  LicenseRenewalRequest,
  RenewalSettlementReference,
} from '../src/daml/licensing.ts';
import { TokenRegistryError } from '../src/integrations/token-registry/error.ts';
import { findActiveLicenses, type RenewalRegistry } from '../src/modules/licenses/index.ts';
import { appDependencies } from './fixtures/dependencies.ts';

const pools: Pool[] = [];

function poolWithRows(rows: readonly object[] = []) {
  const pool = new Pool({
    host: '127.0.0.1',
    database: 'pqs-test',
    user: 'pqs-test',
    password: 'test',
  });
  pools.push(pool);
  const query = vi.spyOn(pool, 'query').mockResolvedValue({ rows } as never);
  return { pool, query };
}

afterEach(async () => {
  await Promise.all(pools.splice(0).map((pool) => pool.end()));
});

const licensePayload = (provider: string, user: string, licenseNum: string) => ({
  provider,
  user,
  uuid: '00000000-0000-4000-8000-000000000001',
  licenseNum,
  expiresAt: '2026-10-30T00:00:00Z',
  params: { meta: { values: {} } },
});

const renewalPayload = (requestId: string, provider: string, user: string, licenseNum: string) => ({
  requestId,
  provider,
  user,
  uuid: '00000000-0000-4000-8000-000000000001',
  licenseNum,
  licenseFeeAmount: '12.3400000000',
  licenseFeeInstrumentId: { admin: 'provider::test', id: 'test-token' },
  licenseExtensionDuration: { microseconds: '86400000000' },
  settleBefore: '2026-10-22T14:00:00.123456Z',
  requestedAt: '2026-10-22T12:00:00.123456Z',
  description: 'Renewal test',
  settlementReference: ContractId(RenewalSettlementReference).decoder.runWithException(
    'settlement-reference-test',
  ),
  originalRequestCid: null,
});

function row(
  licenseId: string,
  license: ReturnType<typeof licensePayload>,
  renewalId: string | null = null,
  renewal: ReturnType<typeof renewalPayload> | null = null,
  allocationId: string | null = null,
) {
  return {
    license_contract_id: licenseId,
    license_payload: license,
    renewal_contract_id: renewalId,
    renewal_payload: renewal,
    allocation_contract_id: allocationId,
  };
}

/** Builds an app in shared-secret mode whose PQS returns the rows visible to the queried party. */
function licenseApp(
  rows: ReturnType<typeof row>[] = [],
  ledger = appDependencies.ledger,
  registry?: RenewalRegistry,
) {
  const { pool, query } = poolWithRows();
  query.mockImplementation((_sql: unknown, values?: unknown) => {
    const party = Array.isArray(values) ? values[4] : undefined;
    return Promise.resolve({
      rows: rows.filter(
        ({ license_payload: { provider, user } }) => party === provider || party === user,
      ),
    }) as never;
  });
  const application = readApplicationConfig({
    AUTH_MODE: 'shared-secret',
    APP_PROVIDER_PARTY: 'provider::test',
  });
  const app = createApp({ ...appDependencies, application, ledger, pqs: pool, registry });
  const request = (path: string, options?: RequestInit) =>
    app.handle(new Request(`http://localhost${path}`, options));
  async function login(username: string) {
    const response = await request('/login', {
      method: 'POST',
      body: new URLSearchParams({ username }),
    });
    expect(response.status).toBe(302);
    const cookie = response.headers.get('set-cookie')?.split(';')[0] ?? '';
    expect(cookie).toMatch(/^JSESSIONID=/);
    return cookie;
  }
  const register = (cookie: string, username: string, partyId: string) =>
    request('/admin/tenant-registrations', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId: username, partyId, users: [username] }),
    });
  return { request, login, register, query };
}

test('Lists party-visible licenses and renewals with the API fields, ordering and deadline boundaries', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-30T00:00:00Z'));
  try {
    const provider = 'provider::test';
    const user = 'user::test';
    const boundary = '2026-10-30T00:00:00Z';
    const before = '2026-10-29T23:59:59.999999Z';
    const after = '2026-10-30T00:00:00.000001Z';
    const mainLicense = {
      ...licensePayload(provider, user, '2'),
      params: { meta: { values: { plan: 'standard' } } },
    };
    const { request, login, register } = licenseApp([
      row('ten', { ...licensePayload(provider, user, '10'), expiresAt: after }),
      row('main', mainLicense, 'future-renewal', {
        ...renewalPayload('future', provider, user, '2'),
        requestedAt: after,
        settleBefore: after,
      }),
      row(
        'main',
        mainLicense,
        'exact-renewal',
        {
          ...renewalPayload('exact', provider, user, '2'),
          requestedAt: boundary,
          settleBefore: boundary,
        },
        'allocation-cid',
      ),
      row('main', mainLicense, 'past-renewal', {
        ...renewalPayload('past', provider, user, '2'),
        requestedAt: before,
        settleBefore: before,
      }),
      row('other-customer', {
        ...licensePayload(provider, 'another::test', '1'),
        expiresAt: before,
      }),
      row('other-provider', licensePayload('another-provider::test', 'another::test', '1')),
    ]);
    const admin = await login('app-provider');
    expect((await register(admin, 'customer', user)).status).toBe(201);
    expect((await register(admin, 'outsider', 'outsider::test')).status).toBe(201);

    const response = await request('/licenses', { headers: { cookie: admin } });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const licenses = (await response.json()) as {
      contractId: string;
      isExpired: boolean;
      renewalRequests: unknown[];
    }[];
    expect(
      licenses.map(({ contractId, isExpired }: { contractId: string; isExpired: boolean }) => [
        contractId,
        isExpired,
      ]),
    ).toEqual([
      ['other-customer', true],
      ['main', true],
      ['ten', false],
    ]);
    const main = licenses[1];
    expect(main).toMatchObject({
      contractId: 'main',
      provider,
      user,
      uuid: mainLicense.uuid,
      licenseNum: 2,
      expiresAt: boundary,
      params: { meta: { data: { plan: 'standard' } } },
      renewalRequests: [
        { contractId: 'past-renewal', settleDeadlinePassed: true },
        { contractId: 'exact-renewal', settleDeadlinePassed: true },
        { contractId: 'future-renewal', settleDeadlinePassed: false },
      ],
    });
    expect(main.renewalRequests[0]).not.toHaveProperty('allocationCid');
    expect(main.renewalRequests[1] as unknown).toEqual({
      contractId: 'exact-renewal',
      provider,
      user,
      uuid: mainLicense.uuid,
      licenseNum: 2,
      licenseFeeAmount: 12.34,
      licenseFeeInstrument: 'test-token',
      licenseExtensionDuration: '1 days',
      requestedAt: boundary,
      settleBefore: boundary,
      description: 'Renewal test',
      requestId: 'exact',
      settleDeadlinePassed: true,
      allocationCid: 'allocation-cid',
    });
    expect(licenses[2].renewalRequests).toEqual([]);

    const customer = await request('/licenses', { headers: { cookie: await login('customer') } });
    expect(customer.status).toBe(200);
    expect(await customer.json()).toEqual(licenses.slice(1));
    const outsider = await request('/licenses', { headers: { cookie: await login('outsider') } });
    expect(outsider.status).toBe(200);
    expect(await outsider.json()).toEqual([]);
  } finally {
    clock.mockRestore();
  }
});

test.each(['9007199254740993', '12345678.1234567890'])(
  'Preserves the renewal fee %s as a JSON number on the wire',
  async (licenseFeeAmount) => {
    const provider = 'provider::test';
    const user = 'user::test';
    const license = licensePayload(provider, user, '1');
    const renewal = { ...renewalPayload('request', provider, user, '1'), licenseFeeAmount };
    const { request, login } = licenseApp([row('license', license, 'renewal', renewal)]);

    const response = await request('/licenses', {
      headers: { cookie: await login('app-provider') },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await response.text()).toContain(`"licenseFeeAmount":${licenseFeeAmount},`);
  },
);

test('Protects the license query and sanitizes PQS failures', async () => {
  const { request, login, query } = licenseApp();
  const anonymous = await request('/licenses');
  expect(anonymous.status).toBe(401);
  expect(anonymous.headers.get('content-type')).toBe('application/problem+json');
  expect(query).not.toHaveBeenCalled();

  query.mockRejectedValueOnce(new Error('Private database diagnostic') as never);
  const failure = await request('/licenses', { headers: { cookie: await login('app-provider') } });
  expect(failure.status).toBe(500);
  expect(failure.headers.get('content-type')).toBe('application/problem+json');
  expect(await failure.json()).toEqual({ message: 'Internal Server Error' });
});

test.each([
  { field: 'invalid renewal date', override: { requestedAt: 'not-a-timestamp' } },
  { field: 'unreadable renewal fee', override: { licenseFeeAmount: 'not-a-decimal' } },
  { field: 'empty renewal fee', override: { licenseFeeAmount: '' } },
])('Returns a generic server error for a PQS row with an $field', async ({ override }) => {
  const provider = 'provider::test';
  const user = 'user::test';
  const license = licensePayload(provider, user, '1');
  const renewal = { ...renewalPayload('request', provider, user, '1'), ...override };
  const { request, login } = licenseApp([row('license', license, 'renewal', renewal)]);

  const response = await request('/licenses', { headers: { cookie: await login('app-provider') } });

  expect(response.status).toBe(500);
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  expect(await response.json()).toEqual({ message: 'Internal Server Error' });
});

const expireContractId = 'license-to-expire';
const expireCommandId = 'expire+command';
const expireMetadata = { reason: 'Customer offboarded', Note: 'Submitted note' };

function expirationApp() {
  const post = vi.fn(async (_path: string, _body: unknown) => ({
    transaction: {
      updateId: 'expiration-update',
      events: [
        {
          ExercisedEvent: {
            contractId: expireContractId,
            choice: License.License_Expire.choiceName,
            nodeId: 0,
            exerciseResult: {},
          },
        },
      ],
    },
  }));
  const { request, login, register, query } = licenseApp([], {
    ...appDependencies.ledger,
    client: { post } as unknown as typeof appDependencies.ledger.client,
  });

  function seedLicense(payload = licensePayload('provider::test', 'user::test', '1')) {
    query.mockResolvedValueOnce({ rows: [{ contract_id: expireContractId, payload }] } as never);
  }

  function expire(
    cookie: string,
    body: unknown = { meta: { data: expireMetadata } },
    commandId: string | null = expireCommandId,
  ) {
    const search = commandId === null ? '' : `?commandId=${encodeURIComponent(commandId)}`;
    return request(`/licenses/${expireContractId}:expire${search}`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  return { login, register, query, post, seedLicense, expire };
}

test.each([
  { username: 'app-provider', note: expireMetadata.Note },
  { username: 'customer', note: 'Triggered by user request' },
])(
  'Archives as AppProvider for $username and preserves the API contract',
  async ({ username, note }) => {
    const { login, register, query, post, seedLicense, expire } = expirationApp();
    const admin = await login('app-provider');
    expect((await register(admin, 'customer', 'user::test')).status).toBe(201);
    const cookie = username === 'app-provider' ? admin : await login(username);
    seedLicense();

    const response = await expire(cookie);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/^text\/plain/);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.text()).toBe('License expired successfully');
    expect(query).toHaveBeenCalledWith(
      'SELECT contract_id, payload FROM active($1) WHERE contract_id = $2',
      [License.templateId.slice(1), expireContractId],
    );
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith(
      '/v2/commands/submit-and-wait-for-transaction',
      expect.objectContaining({
        commands: {
          userId: appDependencies.ledger.ledgerUserId,
          commandId: expireCommandId,
          actAs: ['provider::test'],
          readAs: ['provider::test'],
          commands: [
            {
              ExerciseCommand: {
                contractId: expireContractId,
                templateId: License.templateId,
                choice: License.License_Expire.choiceName,
                choiceArgument: {
                  actor: 'provider::test',
                  meta: { values: { ...expireMetadata, Note: note } },
                },
              },
            },
          ],
        },
      }),
      undefined,
      expect.any(Object),
    );
  },
);

test('Rejects anonymous expiration before querying PQS', async () => {
  const { query, post, expire } = expirationApp();
  expect((await expire('')).status).toBe(401);
  expect(query).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

test.each([
  { name: 'an unrelated caller', requester: 'outsider::test', provider: 'provider::test' },
  { name: 'an AppProvider outside the license', requester: 'user::test', provider: 'other::test' },
])('Forbids expiration by $name without submitting a command', async ({ requester, provider }) => {
  const { login, register, post, seedLicense, expire } = expirationApp();
  const admin = await login('app-provider');
  expect((await register(admin, 'requester', requester)).status).toBe(201);
  seedLicense(licensePayload(provider, 'user::test', '1'));

  expect((await expire(await login('requester'))).status).toBe(403);
  expect(post).not.toHaveBeenCalled();
});

test.each([
  { field: 'missing command ID', commandId: null, body: { meta: {} } },
  { field: 'missing metadata', commandId: expireCommandId, body: {} },
  { field: 'metadata with an array', commandId: expireCommandId, body: { meta: { data: [] } } },
  {
    field: 'metadata with a non-string value',
    commandId: expireCommandId,
    body: { meta: { data: { reason: 5 } } },
  },
])('Rejects expiration with $field before reading PQS', async ({ commandId, body }) => {
  const { login, query, post, expire } = expirationApp();
  const response = await expire(await login('app-provider'), body, commandId);
  expect(response.status).toBe(400);
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  expect(query).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

test('Returns 404 if the license is absent or was already archived on the ledger', async () => {
  const { login, post, seedLicense, expire } = expirationApp();
  const cookie = await login('app-provider');
  const missing = await expire(cookie);
  expect(missing.status).toBe(404);
  expect(await missing.json()).toEqual({ message: 'License not found' });
  expect(post).not.toHaveBeenCalled();

  seedLicense();
  post.mockRejectedValueOnce({
    code: 'CONTRACT_NOT_FOUND',
    cause: 'The license has already been archived',
    context: {},
    errorCategory: 11,
    grpcCodeValue: 5,
  } satisfies JsCantonError);
  const archived = await expire(cookie);
  expect(archived.status).toBe(404);
  expect(await archived.json()).toEqual({ message: 'License not found' });
  expect(post).toHaveBeenCalledTimes(1);
});

const renewalContractId = 'license-to-renew';
const renewalCommandId = 'renew+command';
const renewalBody = `{
  "licenseFeeCc": 987654321012345678.1234567890,
  "licenseExtensionDuration": "P1DT0.000002S",
  "settleBeforeDuration": "PT2H0.000003S",
  "description": "Extend the license"
}`;

/** Builds an app whose renewals succeed once `seedLicense` runs. Until then the license is missing. */
function renewalApp() {
  const getRegistryAdminId = vi.fn(async () => 'registry::test');
  const post = vi.fn(async (_path: string, _body: unknown) => ({
    transaction: {
      updateId: 'renewal-update',
      events: [
        {
          ExercisedEvent: {
            contractId: renewalContractId,
            choice: License.License_Renew.choiceName,
            nodeId: 0,
            exerciseResult: 'new-renewal-request',
          },
        },
      ],
    },
  }));
  const { request, login, register, query } = licenseApp(
    [],
    {
      ...appDependencies.ledger,
      client: { post } as unknown as typeof appDependencies.ledger.client,
    },
    {
      getRegistryAdminId,
      getAllocationFactoryContext: vi.fn(),
      getSettlementFactoryContext: vi.fn(),
    },
  );

  /** Makes the next PQS query return the license, owned by the given provider. */
  function seedLicense(provider = 'provider::test') {
    query.mockResolvedValueOnce({
      rows: [
        { contract_id: renewalContractId, payload: licensePayload(provider, 'user::test', '1') },
      ],
    } as never);
  }

  /** Posts a renewal with a raw body. A null command ID omits it. */
  function renew(cookie: string, body = renewalBody, commandId: string | null = renewalCommandId) {
    const search = commandId === null ? '' : `?commandId=${encodeURIComponent(commandId)}`;
    return request(`/licenses/${renewalContractId}:renew${search}`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json; charset=utf-8' },
      body,
    });
  }

  return { login, register, renew, query, post, getRegistryAdminId, seedLicense };
}

test('Requests a renewal as AppProvider with the exact fee, deadlines and command ID', async () => {
  const { login, renew, seedLicense, post, getRegistryAdminId } = renewalApp();
  seedLicense();
  const cookie = await login('app-provider');
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-03T12:00:00.125Z'));
  getRegistryAdminId.mockImplementationOnce(async () => {
    clock.mockReturnValue(Date.parse('2026-12-03T12:00:05.125Z'));
    return 'registry::test';
  });
  try {
    const response = await renew(cookie);
    expect(response.status).toBe(201);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.text()).toBe('');
  } finally {
    clock.mockRestore();
  }
  expect(getRegistryAdminId).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledWith(
    '/v2/commands/submit-and-wait-for-transaction',
    expect.objectContaining({
      commands: {
        userId: appDependencies.ledger.ledgerUserId,
        commandId: renewalCommandId,
        actAs: ['provider::test'],
        readAs: ['provider::test'],
        commands: [
          {
            ExerciseCommand: {
              contractId: renewalContractId,
              templateId: License.templateId,
              choice: License.License_Renew.choiceName,
              choiceArgument: {
                requestId: renewalCommandId,
                licenseFeeInstrumentId: { admin: 'registry::test', id: 'Amulet' },
                licenseFeeAmount: '987654321012345678.1234567890',
                licenseExtensionDuration: { microseconds: '86400000002' },
                requestedAt: '2026-12-03T12:00:05.125000Z',
                settleBefore: '2026-12-03T14:00:05.125003Z',
                description: 'Extend the license',
              },
            },
          },
        ],
      },
    }),
    undefined,
    expect.any(Object),
  );
});

test('Checks admin access before parsing or reading PQS for a renewal', async () => {
  const { query, getRegistryAdminId, post, login, register, renew } = renewalApp();
  expect((await renew('', '{', null)).status).toBe(401);
  const admin = await login('app-provider');
  expect((await register(admin, 'customer', 'provider::test')).status).toBe(201);
  expect((await renew(await login('customer'), '{', null)).status).toBe(403);
  expect((await renew(admin, '{')).status).toBe(400);
  expect((await renew(admin, renewalBody, null)).status).toBe(400);
  expect(query).not.toHaveBeenCalled();
  expect(getRegistryAdminId).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

test('Stops a renewal when the license is missing, owned by another provider or archived', async () => {
  const { login, renew, seedLicense, getRegistryAdminId, post } = renewalApp();
  const admin = await login('app-provider');
  expect((await renew(admin)).status).toBe(404);
  seedLicense('other-provider::test');
  expect((await renew(admin)).status).toBe(403);
  expect(getRegistryAdminId).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();

  seedLicense();
  post.mockRejectedValueOnce({
    code: 'CONTRACT_NOT_FOUND',
    cause: 'The license has already been archived',
    context: {},
    errorCategory: 11,
    grpcCodeValue: 5,
  } satisfies JsCantonError);
  const archived = await renew(admin);
  expect(archived.status).toBe(404);
  expect(await archived.json()).toEqual({ message: 'License not found' });
});

/** Builds the error Canton returns with this code and category. */
const cantonError = (code: string, errorCategory: number) =>
  ({ code, cause: 'diagnostic', context: {}, errorCategory }) satisfies Partial<JsCantonError>;

test.each([
  ['accepted duplicate', cantonError('DUPLICATE_COMMAND', 10), 409, null],
  ['duplicate in progress', cantonError('SUBMISSION_ALREADY_IN_FLIGHT', 2), 409, '5'],
  ['ledger timeout', cantonError('REQUEST_TIME_OUT', 3), 504, null],
  ['HTTP timeout', new DOMException('Timed out', 'TimeoutError'), 504, null],
  ['plain-text gateway error', 'Bad Gateway', 504, null],
  ['dropped connection', new TypeError('fetch failed'), 504, null],
  ['definite rejection', cantonError('DAML_FAILURE', 9), 500, null],
] as const)('Reports the outcome of a %s', async (_label, failure, status, retryAfter) => {
  const renewal = renewalApp();
  renewal.seedLicense();
  renewal.post.mockRejectedValueOnce(failure);
  const renewed = await renewal.renew(await renewal.login('app-provider'));
  expect(renewed.status).toBe(status);
  expect(renewed.headers.get('retry-after')).toBe(retryAfter);

  const withdrawal = withdrawalApp();
  withdrawal.seedRequest();
  withdrawal.post.mockRejectedValueOnce(failure);
  const withdrawn = await withdrawal.withdraw(await withdrawal.login('app-provider'));
  expect(withdrawn.status).toBe(status);
});

test('Returns 504 when the ledger confirms a renewal but its result cannot be decoded', async () => {
  const renewal = renewalApp();
  renewal.seedLicense();
  renewal.post.mockResolvedValueOnce({ transaction: { updateId: 'renewal-update', events: [] } });
  const response = await renewal.renew(await renewal.login('app-provider'));
  expect(response.status).toBe(504);
});

test('Reports an unavailable Registry without submitting a renewal', async () => {
  const { login, renew, seedLicense, getRegistryAdminId, post } = renewalApp();
  seedLicense();
  getRegistryAdminId.mockRejectedValueOnce(new Error('Sensitive registry details'));
  const response = await renew(await login('app-provider'));
  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({ message: 'Internal Server Error' });
  expect(post).not.toHaveBeenCalled();
});

test('Logs why the Registry failed without publishing it or its cause', async () => {
  const { login, renew, seedLicense, getRegistryAdminId } = renewalApp();
  seedLicense();
  const message = 'Token Registry registry/metadata/v1/info returned HTTP 503';
  getRegistryAdminId.mockRejectedValueOnce(
    new TokenRegistryError(message, { cause: new Error('Sensitive registry details') }),
  );
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const response = await renew(await login('app-provider'));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: 'Internal Server Error' });
    expect(log.mock.calls).toEqual([
      ['Processing license renewal failed', { errorName: 'TokenRegistryError', message }],
    ]);
  } finally {
    log.mockRestore();
  }
});

const withdrawContractId = 'allocation-request-to-withdraw';
const withdrawCommandId = 'withdraw+command';

/** Builds an app whose withdrawals succeed once `seedRequest` runs. Until then the request is missing. */
function withdrawalApp() {
  const post = vi.fn(async (_path: string, _body: unknown) => ({
    transaction: {
      updateId: 'withdrawal-update',
      events: [
        {
          ExercisedEvent: {
            contractId: withdrawContractId,
            choice: AllocationRequest.AllocationRequest_Withdraw.choiceName,
            nodeId: 0,
            exerciseResult: { meta: { values: {} } },
          },
        },
      ],
    },
  }));
  const { request, login, register, query } = licenseApp([], {
    ...appDependencies.ledger,
    client: { post } as unknown as typeof appDependencies.ledger.client,
  });
  /** Makes the next PQS query return an allocation request that this party executes. */
  function seedRequest(executor = 'provider::test') {
    query.mockResolvedValueOnce({
      rows: [
        {
          contract_id: withdrawContractId,
          payload: {
            originalRequestCid: null,
            settlement: {
              id: 'withdrawal-test',
              cid: null,
              executors: [executor],
              meta: { values: {} },
            },
            allocations: [],
            requestedAt: '2026-12-03T12:00:00Z',
            settleAt: null,
            availableActions: [],
            meta: { values: {} },
          },
        },
      ],
    } as never);
  }
  /** Posts a withdrawal. A null command ID omits it, and `action` replaces the ID and suffix in the path. */
  function withdraw(
    cookie: string,
    commandId: string | null = withdrawCommandId,
    action = `${withdrawContractId}:withdraw`,
  ) {
    const search = commandId === null ? '' : `?commandId=${encodeURIComponent(commandId)}`;
    return request(`/license-renewal-requests/${action}${search}`, {
      method: 'POST',
      headers: { cookie },
    });
  }
  return { login, register, withdraw, query, post, seedRequest };
}

test('Confirms withdrawal on the AllocationRequest interface using the provider and original command ID', async () => {
  const { login, withdraw, seedRequest, query, post } = withdrawalApp();
  seedRequest();
  const response = await withdraw(await login('app-provider'));
  expect(response.status).toBe(204);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.text()).toBe('');
  expect(query).toHaveBeenCalledWith(
    'SELECT contract_id, payload FROM active($1) WHERE contract_id = $2',
    [AllocationRequest.templateId.slice(1), withdrawContractId],
  );
  expect(post).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledWith(
    '/v2/commands/submit-and-wait-for-transaction',
    expect.objectContaining({
      commands: {
        userId: appDependencies.ledger.ledgerUserId,
        commandId: withdrawCommandId,
        actAs: ['provider::test'],
        readAs: ['provider::test'],
        commands: [
          {
            ExerciseCommand: {
              templateId: AllocationRequest.templateId,
              contractId: withdrawContractId,
              choice: AllocationRequest.AllocationRequest_Withdraw.choiceName,
              choiceArgument: {
                actors: ['provider::test'],
                extraArgs: { context: { values: {} }, meta: { values: {} } },
              },
            },
          },
        ],
      },
    }),
    undefined,
    expect.any(Object),
  );
});

test('Authorizes withdrawal before any query and rejects blank IDs and unknown actions', async () => {
  const { login, register, withdraw, query, post } = withdrawalApp();
  expect((await withdraw('', null)).status).toBe(401);
  const admin = await login('app-provider');
  expect((await register(admin, 'customer', 'provider::test')).status).toBe(201);
  expect((await withdraw(await login('customer'))).status).toBe(403);
  expect((await withdraw(admin, null)).status).toBe(400);
  expect((await withdraw(admin, ' ')).status).toBe(400);
  expect((await withdraw(admin, withdrawCommandId, ':withdraw')).status).toBe(400);
  expect((await withdraw(admin, withdrawCommandId, `${withdrawContractId}:reject`)).status).toBe(
    404,
  );
  expect(query).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

test('Forbids withdrawing an allocation request executed by another party', async () => {
  const { login, withdraw, seedRequest, post } = withdrawalApp();
  seedRequest('other-provider::test');
  expect((await withdraw(await login('app-provider'))).status).toBe(403);
  expect(post).not.toHaveBeenCalled();
});

test('Returns 404 for missing or concurrently archived allocation requests', async () => {
  const { login, withdraw, seedRequest, post } = withdrawalApp();
  const admin = await login('app-provider');
  const missing = await withdraw(admin);
  expect(missing.status).toBe(404);
  expect(await missing.json()).toEqual({ message: 'Allocation request not found' });
  expect(post).not.toHaveBeenCalled();

  seedRequest();
  post.mockRejectedValueOnce({
    code: 'CONTRACT_NOT_FOUND',
    cause: 'A concurrent command archived the allocation request',
    context: {},
    errorCategory: 11,
    grpcCodeValue: 5,
  } satisfies JsCantonError);
  const archived = await withdraw(admin);
  expect(archived.status).toBe(404);
  expect(await archived.json()).toEqual({ message: 'Allocation request not found' });
  expect(post).toHaveBeenCalledTimes(1);
});

test('Distinguishes a failed withdrawal lookup from an unreadable ledger result', async () => {
  const { login, withdraw, seedRequest, query, post } = withdrawalApp();
  const admin = await login('app-provider');
  query.mockRejectedValueOnce(new Error('private PQS diagnostics') as never);
  const queryFailure = await withdraw(admin);
  expect(queryFailure.status).toBe(500);
  expect(await queryFailure.json()).toEqual({ message: 'Internal Server Error' });
  expect(post).not.toHaveBeenCalled();

  seedRequest();
  post.mockResolvedValueOnce({ transaction: { updateId: 'unexpected-update', events: [] } });
  const ledgerFailure = await withdraw(admin);
  expect(ledgerFailure.status).toBe(504);
  expect(post).toHaveBeenCalledTimes(1);
});

test('Rejects an impossible settlement deadline before contacting any dependency', async () => {
  const { login, renew, seedLicense, query, getRegistryAdminId, post } = renewalApp();
  seedLicense();
  getRegistryAdminId.mockRejectedValueOnce(new Error('Registry offline'));

  const body = renewalBody.replace('PT2H0.000003S', 'P3650000D');
  const response = await renew(await login('app-provider'), body);
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ message: 'Invalid settleBeforeDuration' });
  expect(query).not.toHaveBeenCalled();
  expect(getRegistryAdminId).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

test('groups joined rows by license while retaining absent renewals and every allocation match', async () => {
  const licenseA = licensePayload('provider::test', 'user::test', '1');
  const licenseB = licensePayload('provider::test', 'another-user::test', '1');
  const noRenewals = licensePayload('provider::test', 'user::test', '2');
  const renewalA = renewalPayload('request-a', 'provider::test', 'user::test', '1');
  const renewalD = { ...renewalA, licenseFeeAmount: '98.7600000000' };
  const renewalB = renewalPayload('request-b', 'provider::test', 'another-user::test', '1');
  const { pool, query } = poolWithRows([
    row('license-a', licenseA, 'renewal-a', renewalA, 'allocation-a'),
    row('license-b', licenseB, 'renewal-b', renewalB, 'allocation-b'),
    row('license-a', licenseA, 'renewal-a', renewalA, 'allocation-a-2'),
    row(
      'license-a',
      licenseA,
      'renewal-c',
      renewalPayload('request-c', 'provider::test', 'user::test', '1'),
    ),
    row('license-a', licenseA, 'renewal-d', renewalD, 'allocation-d'),
    row('license-no-renewals', noRenewals),
  ]);
  const party = "user' OR true --";

  const results = await findActiveLicenses(pool, party);

  expect(query).toHaveBeenCalledTimes(1);
  expect(query).toHaveBeenCalledWith(expect.any(String), [
    License.templateId.slice(1),
    LicenseRenewalRequest.templateId.slice(1),
    AllocationRequest.templateId.slice(1),
    Allocation.templateId.slice(1),
    party,
  ]);
  expect(results.map(({ license }) => license.contractId.toString())).toEqual([
    'license-a',
    'license-b',
    'license-no-renewals',
  ]);
  expect(results[0]?.license.payload).toEqual(licenseA);
  expect(
    results[0]?.renewals.map(({ renewal, allocationCid }) => [
      renewal.contractId.toString(),
      allocationCid?.toString(),
    ]),
  ).toEqual([
    ['renewal-a', 'allocation-a'],
    ['renewal-a', 'allocation-a-2'],
    ['renewal-c', undefined],
    ['renewal-d', 'allocation-d'],
  ]);
  expect(results[0]?.renewals[3]?.renewal.payload).toEqual(renewalD);
  expect(results[2]?.renewals).toEqual([]);
  expect(
    results[1]?.renewals.map(({ renewal, allocationCid }) => [
      renewal.contractId.toString(),
      allocationCid?.toString(),
    ]),
  ).toEqual([['renewal-b', 'allocation-b']]);
  expect(results[0]?.renewals[0]?.renewal.payload).toEqual(renewalA);
});

test('returns an empty list when the party has no visible licenses', async () => {
  const { pool } = poolWithRows();

  expect(await findActiveLicenses(pool, 'unknown-party::test')).toEqual([]);
});

test('preserves the database error cause', async () => {
  const { pool, query } = poolWithRows();
  const databaseError = new Error('connection rejected');
  query.mockRejectedValue(databaseError as never);

  await expect(findActiveLicenses(pool, 'user::test')).rejects.toMatchObject({
    message: 'Failed to list active licenses',
    cause: databaseError,
  });
});

const validLicense = licensePayload('provider::test', 'user::test', '1');
const validRenewal = renewalPayload('request', 'provider::test', 'user::test', '1');
const baseRow = {
  license_contract_id: 'license-bad',
  license_payload: validLicense,
  renewal_contract_id: 'renewal-good',
  renewal_payload: validRenewal,
  allocation_contract_id: null,
};

const invalidRows = [
  {
    field: 'license',
    row: {
      ...baseRow,
      license_payload: { provider: 42 },
      renewal_contract_id: null,
      renewal_payload: null,
    },
    expected: 'Failed to decode PQS contract license-bad',
  },
  {
    field: 'renewal',
    row: { ...baseRow, renewal_contract_id: 'renewal-bad', renewal_payload: { requestId: 42 } },
    expected: 'Failed to decode PQS contract renewal-bad',
  },
  {
    field: 'allocation ID',
    row: { ...baseRow, allocation_contract_id: 42 },
    expected: 'expected a string, got a number',
  },
];

test.each(invalidRows)('rejects an invalid $field row', async ({ row: invalidRow, expected }) => {
  const { pool } = poolWithRows([invalidRow]);
  await expect(findActiveLicenses(pool, 'user::test')).rejects.toThrow(expected);
});
