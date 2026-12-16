import type { JsCantonError } from '@canton-network/core-ledger-client';
import type { LedgerCommonSchemas } from '@canton-network/core-ledger-client-types';
import { ContractId } from '@daml/types';
import { Pool } from 'pg';
import { afterEach, expect, test, vi } from 'vitest';
import { createApp } from '../src/app.ts';
import { readApplicationConfig } from '../src/config/application.ts';
import { AppInstall } from '../src/daml/licensing.ts';
import { appDependencies } from './fixtures/dependencies.ts';

const pools: Pool[] = [];
const providerParty = 'provider-party';
const customerParty = 'customer-party';
const contractId = 'installation-contract';
const commandId = 'cancel-command';
const operationMeta = { data: { reason: 'Customer cancelled' } };

/** Builds a typed active installation row in the shape returned by PQS. */
function installRow(id: string, provider: string, user: string) {
  const payload: AppInstall = {
    provider,
    user,
    meta: { values: { source: 'customer-request' } },
    numLicensesCreated: '0',
  };
  return { contract_id: id, payload };
}

function exerciseResponse(
  choice: string,
  choiceArgument: LedgerCommonSchemas['ExercisedEvent']['choiceArgument'],
  exerciseResult: LedgerCommonSchemas['ExercisedEvent']['exerciseResult'],
) {
  const event: LedgerCommonSchemas['Event'] = {
    ExercisedEvent: {
      offset: 42,
      nodeId: 0,
      contractId: ContractId(AppInstall).decoder.runWithException(contractId),
      templateId: AppInstall.templateId,
      choice,
      choiceArgument,
      actingParties: [providerParty],
      consuming: true,
      witnessParties: [providerParty],
      lastDescendantNodeId: 0,
      exerciseResult,
      packageName: 'quickstart-licensing',
      acsDelta: true,
    },
  };
  return {
    transaction: {
      updateId: 'installation-action-update',
      offset: 42,
      events: [event],
      effectiveAt: '2026-11-24T12:00:00Z',
      recordTime: '2026-11-24T12:00:00Z',
      synchronizerId: 'synchronizer::test',
    },
  };
}

function cancelResponse() {
  return exerciseResponse(
    AppInstall.AppInstall_Cancel.choiceName,
    { actor: providerParty, meta: { values: operationMeta.data } },
    {},
  );
}

/** Creates the app with shared-secret sessions and observable PQS and ledger boundaries. */
function setup(rows: readonly object[], ledgerResponse: unknown = cancelResponse()) {
  const pqs = new Pool();
  pools.push(pqs);
  const query = vi.spyOn(pqs, 'query').mockResolvedValue({ rows } as never);
  const submissions: { path: string; body: unknown }[] = [];
  const ledgerResult = vi.fn(async () => {
    if (ledgerResponse instanceof Error) throw ledgerResponse;
    return ledgerResponse;
  });
  const client = {
    async post(path: string, body: unknown) {
      submissions.push({ path, body });
      return ledgerResult();
    },
  };
  const application = readApplicationConfig({
    AUTH_MODE: 'shared-secret',
    APP_PROVIDER_PARTY: providerParty,
  });
  const app = createApp({
    ...appDependencies,
    ledger: { client, ledgerUserId: 'backend-service' } as never,
    application,
    pqs,
  });

  async function login(username: string) {
    const response = await app.handle(
      new Request('http://localhost/login', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ username }),
      }),
    );
    expect(response.status).toBe(302);
    const cookie = response.headers.get('set-cookie')?.split(';')[0] ?? '';
    expect(cookie).toMatch(/^JSESSIONID=/);
    return cookie;
  }

  async function registerUser(cookie: string, username: string, partyId: string) {
    const response = await app.handle(
      new Request('http://localhost/admin/tenant-registrations', {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ tenantId: username, partyId, users: [username] }),
      }),
    );
    expect(response.status).toBe(201);
  }

  return { app, login, registerUser, query, submissions, ledgerResult };
}

/** Sends a cancellation request using the public command ID and metadata shape. */
function cancel(
  app: ReturnType<typeof createApp>,
  cookie: string,
  id = contractId,
  body: unknown = { meta: operationMeta },
  queryCommandId: string | null = commandId,
) {
  const search = queryCommandId === null ? '' : `?commandId=${encodeURIComponent(queryCommandId)}`;
  return app.handle(
    new Request(`http://localhost/app-installs/${encodeURIComponent(id)}:cancel${search}`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
}

afterEach(async () => {
  await Promise.all(pools.splice(0).map((pool) => pool.end()));
});

test.each(['customer', 'app-provider'])(
  'Cancels an installation for the %s session as AppProvider',
  async (username) => {
    const { app, login, registerUser, query, submissions } = setup([
      installRow(contractId, providerParty, customerParty),
    ]);
    const provider = await login('app-provider');
    await registerUser(provider, 'customer', customerParty);
    const cookie = username === 'customer' ? await login('customer') : provider;

    const response = await cancel(app, cookie);

    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(
      'SELECT contract_id, payload FROM active($1) WHERE contract_id = $2',
      ['quickstart-licensing:Licensing.AppInstall:AppInstall', contractId],
    );
    expect(submissions).toHaveLength(1);
    expect(submissions[0]?.path).toBe('/v2/commands/submit-and-wait-for-transaction');
    expect(submissions[0]?.body).toEqual({
      commands: {
        userId: 'backend-service',
        commandId,
        actAs: [providerParty],
        readAs: [providerParty],
        commands: [
          {
            ExerciseCommand: {
              templateId: AppInstall.templateId,
              contractId,
              choice: AppInstall.AppInstall_Cancel.choiceName,
              choiceArgument: {
                actor: providerParty,
                meta: { values: operationMeta.data },
              },
            },
          },
        ],
      },
      transactionFormat: {
        transactionShape: 'TRANSACTION_SHAPE_LEDGER_EFFECTS',
        eventFormat: { filtersByParty: { [providerParty]: {} }, verbose: false },
      },
    });
  },
);

test('Forbids an unrelated party after checking the installation and without submitting', async () => {
  const { app, login, registerUser, query, submissions } = setup([
    installRow(contractId, providerParty, customerParty),
  ]);
  const provider = await login('app-provider');
  await registerUser(provider, 'customer', customerParty);
  await registerUser(provider, 'unrelated', 'unrelated-party');
  const unrelated = await login('unrelated');

  expect((await cancel(app, unrelated)).status).toBe(403);
  expect(query).toHaveBeenCalledTimes(1);
  expect(submissions).toEqual([]);
});

test('Returns not found for an absent installation without submitting', async () => {
  const { app, login, submissions } = setup([]);
  expect((await cancel(app, await login('app-provider'))).status).toBe(404);
  expect(submissions).toEqual([]);
});

test.each([
  ['app-installs/id:cancel', JSON.stringify({ meta: operationMeta }), 401],
  ['app-installs/id:cancel', '{"meta":42}', 401],
  ['app-install-requests/id:reject', '{"meta":42}', 401],
  ['app-installs/id:cancel', '{', 401],
  ['app-install-requests/id:reject', '{', 401],
  ['licenses/id:expire', '{', 401],
  ['app-installs/id:toString', '{', 404],
  ['app-installs/id', '{}', 404],
] as const)(
  'Checks routing and authorization before validating %s with %s',
  async (path, body, status) => {
    const { app, query, submissions } = setup([
      installRow(contractId, providerParty, customerParty),
    ]);
    const response = await app.handle(
      new Request(`http://localhost/${path}?commandId=${commandId}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      }),
    );
    expect(response.status).toBe(status);
    expect(query).not.toHaveBeenCalled();
    expect(submissions).toEqual([]);
  },
);

test.each([
  ['missing command ID', null, { meta: operationMeta }],
  ['blank command ID', '   ', { meta: operationMeta }],
  ['missing metadata', commandId, {}],
  ['null metadata', commandId, { meta: null }],
  ['non-object metadata data', commandId, { meta: { data: 7 } }],
  ['non-string metadata value', commandId, { meta: { data: { reason: 7 } } }],
])('Rejects cancellation with %s before reading PQS', async (_label, queryCommandId, body) => {
  const { app, login, query, submissions } = setup([
    installRow(contractId, providerParty, customerParty),
  ]);
  const response = await cancel(app, await login('app-provider'), contractId, body, queryCommandId);
  expect(response.status).toBe(400);
  expect(response.headers.get('content-type')).toContain('application/problem+json');
  expect(query).not.toHaveBeenCalled();
  expect(submissions).toEqual([]);
});

test('Returns a sanitized error when the ledger rejects cancellation', async () => {
  const { app, login, submissions } = setup(
    [installRow(contractId, providerParty, customerParty)],
    new Error('private ledger response details'),
  );
  const response = await cancel(app, await login('app-provider'));
  expect(response.status).toBe(500);
  expect(await response.text()).not.toContain('private ledger response details');
  expect(submissions).toHaveLength(1);
});

test('Forbids cancellation if the configured provider is not a signatory', async () => {
  const { app, login, registerUser, query, submissions } = setup([
    installRow(contractId, 'different-provider', customerParty),
  ]);
  const provider = await login('app-provider');
  await registerUser(provider, 'customer', customerParty);
  const response = await cancel(app, await login('customer'));
  expect(response.status).toBe(403);
  expect(query).toHaveBeenCalledTimes(1);
  expect(submissions).toEqual([]);
});

const createCommandId = 'create-license+command';
const licenseMeta = { data: { plan: 'standard' } };
const createBody = { params: { meta: licenseMeta } };

function issueLicense(
  app: ReturnType<typeof createApp>,
  cookie: string,
  body: unknown = createBody,
  queryCommandId: string | null = createCommandId,
) {
  const search = queryCommandId === null ? '' : `?commandId=${encodeURIComponent(queryCommandId)}`;
  return app.handle(
    new Request(`http://localhost/app-installs/${contractId}:create-license${search}`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
}

test.each([
  { body: createBody, values: licenseMeta.data, name: 'supplied' },
  { body: { params: {} }, values: {}, name: 'omitted' },
])(
  'Creates a license with $name metadata and returns the original installation ID',
  async ({ body, values }) => {
    const licenseId = 'new-license';
    const result = { installId: 'successor-installation', licenseId };
    const choice = AppInstall.AppInstall_CreateLicense.choiceName;
    const { app, login, query, submissions } = setup(
      [installRow(contractId, providerParty, customerParty)],
      exerciseResponse(choice, {}, result),
    );

    const response = await issueLicense(app, await login('app-provider'), body);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ installId: contractId, licenseId });
    expect(query).toHaveBeenCalledTimes(1);
    expect(submissions).toEqual([
      {
        path: '/v2/commands/submit-and-wait-for-transaction',
        body: expect.objectContaining({
          commands: {
            userId: 'backend-service',
            commandId: createCommandId,
            actAs: [providerParty],
            readAs: [providerParty],
            commands: [
              {
                ExerciseCommand: {
                  templateId: AppInstall.templateId,
                  contractId,
                  choice,
                  choiceArgument: {
                    uuid: expect.stringMatching(
                      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
                    ),
                    params: { meta: { values } },
                  },
                },
              },
            ],
          },
        }),
      },
    ]);
  },
);

test('Requires an administrator session before looking up the installation to issue a license', async () => {
  const { app, login, registerUser, query, submissions } = setup([
    installRow(contractId, providerParty, customerParty),
  ]);
  const provider = await login('app-provider');
  await registerUser(provider, 'customer', customerParty);

  expect((await issueLicense(app, '')).status).toBe(401);
  expect((await issueLicense(app, await login('customer'))).status).toBe(403);
  expect(query).not.toHaveBeenCalled();
  expect(submissions).toHaveLength(0);
});

test.each([
  { rows: [], expected: 404, name: 'a missing installation' },
  {
    rows: [installRow(contractId, 'other-provider', providerParty)],
    expected: 403,
    name: 'an installation where AppProvider is the user',
  },
])('Refuses to issue a license for $name', async ({ rows, expected }) => {
  const { app, login, submissions } = setup(rows);
  expect((await issueLicense(app, await login('app-provider'))).status).toBe(expected);
  expect(submissions).toHaveLength(0);
});

test.each([
  ['missing command ID', null, createBody],
  ['missing params', createCommandId, { meta: licenseMeta }],
  ['non-object params', createCommandId, { params: [] }],
  ['non-object metadata', createCommandId, { params: { meta: null } }],
  ['non-object metadata data', createCommandId, { params: { meta: { data: [] } } }],
  ['non-string metadata value', createCommandId, { params: { meta: { data: { plan: 7 } } } }],
] as const)('Rejects license creation with %s before reading PQS', async (_label, id, body) => {
  const { app, login, query, submissions } = setup([]);
  const response = await issueLicense(app, await login('app-provider'), body, id);
  expect(response.status).toBe(400);
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  expect(query).not.toHaveBeenCalled();
  expect(submissions).toHaveLength(0);
});

test('Returns 404 when PQS still lists the installation but the ledger has archived it', async () => {
  const { app, login, ledgerResult, submissions } = setup([
    installRow(contractId, providerParty, customerParty),
  ]);
  ledgerResult.mockRejectedValueOnce({
    code: 'CONTRACT_NOT_FOUND',
    cause: 'The installation has already been consumed',
    context: {},
    errorCategory: 11,
    grpcCodeValue: 5,
  } satisfies JsCantonError);

  const response = await issueLicense(app, await login('app-provider'));
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ message: 'Installation not found' });
  expect(submissions).toHaveLength(1);
});
