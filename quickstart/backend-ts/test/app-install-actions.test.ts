import type { JsCantonError } from '@canton-network/core-ledger-client';
import { expect, test } from 'vitest';
import type { createApp } from '../src/app.ts';
import { AppInstall } from '../src/daml/licensing.ts';
import { exerciseResponse, sharedSecretApp, stubLedger, stubPool } from './fixtures/app.ts';
import { appDependencies } from './fixtures/dependencies.ts';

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

/** Builds an app whose PQS returns `rows` and whose ledger returns `ledgerResponse`. */
function setup(
  rows: readonly object[],
  ledgerResponse: unknown = exerciseResponse(
    contractId,
    AppInstall.AppInstall_Cancel.choiceName,
    {},
  ),
) {
  const { pool, query } = stubPool(rows);
  const { ledger, post } = stubLedger(ledgerResponse);
  return { ...sharedSecretApp(providerParty, { ledger, pqs: pool }), query, post };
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

test.each(['customer', 'app-provider'])(
  'Cancels an installation for the %s session as AppProvider',
  async (username) => {
    const { app, login, register, query, post } = setup([
      installRow(contractId, providerParty, customerParty),
    ]);
    const provider = await login('app-provider');
    await register(provider, 'customer', customerParty);
    const cookie = username === 'customer' ? await login('customer') : provider;

    const response = await cancel(app, cookie);

    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(
      'SELECT contract_id, payload FROM active($1) WHERE contract_id = $2',
      ['quickstart-licensing:Licensing.AppInstall:AppInstall', contractId],
    );
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]?.[0]).toBe('/v2/commands/submit-and-wait-for-transaction');
    expect(post.mock.calls[0]?.[1]).toEqual({
      commands: {
        userId: appDependencies.ledger.ledgerUserId,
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
  const { app, login, register, query, post } = setup([
    installRow(contractId, providerParty, customerParty),
  ]);
  const provider = await login('app-provider');
  await register(provider, 'customer', customerParty);
  await register(provider, 'unrelated', 'unrelated-party');
  const unrelated = await login('unrelated');

  expect((await cancel(app, unrelated)).status).toBe(403);
  expect(query).toHaveBeenCalledTimes(1);
  expect(post).not.toHaveBeenCalled();
});

test('Returns not found for an absent installation without submitting', async () => {
  const { app, login, post } = setup([]);
  expect((await cancel(app, await login('app-provider'))).status).toBe(404);
  expect(post).not.toHaveBeenCalled();
});

test('Requires authentication before querying PQS', async () => {
  const { app, query, post } = setup([installRow(contractId, providerParty, customerParty)]);
  const response = await app.handle(
    new Request(`http://localhost/app-installs/${contractId}:cancel?commandId=${commandId}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ meta: operationMeta }),
    }),
  );
  expect(response.status).toBe(401);
  expect(query).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

test.each([
  ['missing command ID', null, { meta: operationMeta }],
  ['missing metadata', commandId, {}],
  ['non-string metadata value', commandId, { meta: { data: { reason: 7 } } }],
])('Rejects cancellation with %s before reading PQS', async (_label, queryCommandId, body) => {
  const { app, login, query, post } = setup([installRow(contractId, providerParty, customerParty)]);
  const response = await cancel(app, await login('app-provider'), contractId, body, queryCommandId);
  expect(response.status).toBe(400);
  expect(response.headers.get('content-type')).toContain('application/problem+json');
  expect(query).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

test('Forbids cancellation if the configured provider is not a signatory', async () => {
  const { app, login, register, query, post } = setup([
    installRow(contractId, 'different-provider', customerParty),
  ]);
  const provider = await login('app-provider');
  await register(provider, 'customer', customerParty);
  const response = await cancel(app, await login('customer'));
  expect(response.status).toBe(403);
  expect(query).toHaveBeenCalledTimes(1);
  expect(post).not.toHaveBeenCalled();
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
    const { app, login, query, post } = setup(
      [installRow(contractId, providerParty, customerParty)],
      exerciseResponse(contractId, choice, result),
    );

    const response = await issueLicense(app, await login('app-provider'), body);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ installId: contractId, licenseId });
    expect(query).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith(
      '/v2/commands/submit-and-wait-for-transaction',
      expect.objectContaining({
        commands: {
          userId: appDependencies.ledger.ledgerUserId,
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
      undefined,
      expect.any(Object),
    );
  },
);

test('Requires an administrator session before looking up the installation to issue a license', async () => {
  const { app, login, register, query, post } = setup([
    installRow(contractId, providerParty, customerParty),
  ]);
  const provider = await login('app-provider');
  await register(provider, 'customer', customerParty);

  expect((await issueLicense(app, '')).status).toBe(401);
  expect((await issueLicense(app, await login('customer'))).status).toBe(403);
  expect(query).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

test.each([
  { rows: [], expected: 404, name: 'a missing installation' },
  {
    rows: [installRow(contractId, 'other-provider', providerParty)],
    expected: 403,
    name: 'an installation where AppProvider is the user',
  },
])('Refuses to issue a license for $name', async ({ rows, expected }) => {
  const { app, login, post } = setup(rows);
  expect((await issueLicense(app, await login('app-provider'))).status).toBe(expected);
  expect(post).not.toHaveBeenCalled();
});

test.each([
  ['missing params', createCommandId, { meta: licenseMeta }],
  ['non-object params', createCommandId, { params: [] }],
  ['non-object metadata', createCommandId, { params: { meta: null } }],
  ['non-string metadata value', createCommandId, { params: { meta: { data: { plan: 7 } } } }],
] as const)('Rejects license creation with %s before reading PQS', async (_label, id, body) => {
  const { app, login, query, post } = setup([]);
  const response = await issueLicense(app, await login('app-provider'), body, id);
  expect(response.status).toBe(400);
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  expect(query).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

test('Returns 404 when PQS still lists the installation but the ledger has archived it', async () => {
  const { app, login, post } = setup([installRow(contractId, providerParty, customerParty)]);
  post.mockRejectedValueOnce({
    code: 'CONTRACT_NOT_FOUND',
    cause: 'The installation has already been consumed',
    context: {},
    errorCategory: 11,
    grpcCodeValue: 5,
  } satisfies JsCantonError);

  const response = await issueLicense(app, await login('app-provider'));
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ message: 'Installation not found' });
  expect(post).toHaveBeenCalledTimes(1);
});
