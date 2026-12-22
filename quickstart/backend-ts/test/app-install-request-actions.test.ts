import type { JsCantonError } from '@canton-network/core-ledger-client';
import { expect, test } from 'vitest';
import type { createApp } from '../src/app.ts';
import { AppInstallRequest } from '../src/daml/licensing.ts';
import { exerciseResponse, sharedSecretApp, stubLedger, stubPool } from './fixtures/app.ts';
import { appDependencies } from './fixtures/dependencies.ts';
import { captureLogs } from './fixtures/logs.ts';

const providerParty = 'provider-party';
const contractId = 'request-contract';
const commandId = 'accept-command';
const installMeta = { data: { description: 'Approved installation' } };
const operationMeta = { data: { reason: 'Customer approved' } };

/** Builds a request contract with metadata in the shape returned by PQS. */
function requestRow(id: string, provider: string, user: string) {
  return {
    contract_id: id,
    payload: {
      provider,
      user,
      meta: { values: { description: 'Requested installation' } },
    },
  };
}

/** The ledger's response to a rejection, whose choice returns Daml Unit. */
const rejectResponse = exerciseResponse(
  contractId,
  AppInstallRequest.AppInstallRequest_Reject.choiceName,
  {},
);

/** Builds an app whose PQS returns `rows` and whose ledger returns `ledgerResponse`. */
function setup(
  rows: readonly object[],
  ledgerResponse: unknown = exerciseResponse(
    contractId,
    AppInstallRequest.AppInstallRequest_Accept.choiceName,
    'created-installation',
  ),
) {
  const { pool, query } = stubPool(rows);
  const { ledger, post } = stubLedger(ledgerResponse);
  return { ...sharedSecretApp(providerParty, { ledger, pqs: pool }), query, post };
}

/** Sends an acceptance request with the API's query command ID and metadata shape. */
function accept(
  app: ReturnType<typeof createApp>,
  cookie: string,
  id = contractId,
  acceptanceCommandId = commandId,
) {
  return app.handle(
    new Request(
      `http://localhost/app-install-requests/${encodeURIComponent(id)}:accept?commandId=${acceptanceCommandId}`,
      {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ installMeta, meta: operationMeta }),
      },
    ),
  );
}

/** Sends a rejection request with operation metadata and its command ID. */
function reject(
  app: ReturnType<typeof createApp>,
  cookie: string,
  id = contractId,
  body: unknown = { meta: operationMeta },
) {
  return app.handle(
    new Request(
      `http://localhost/app-install-requests/${encodeURIComponent(id)}:reject?commandId=${commandId}`,
      {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
    ),
  );
}

test('Accepts a request as AppProvider and returns the installation from the ledger result', async () => {
  /** Supplies the active request observed by the provider. */
  const { app, login, query, post } = setup([
    requestRow(contractId, providerParty, 'customer-party'),
  ]);
  /** Authenticates the AppProvider through its regular shared-secret session. */
  const provider = await login('app-provider');
  /** Exercises the accept choice through the public API. */
  const response = await accept(app, provider);

  expect(response.status).toBe(201);
  expect(response.headers.get('content-type')).toContain('application/json');
  expect(await response.json()).toEqual({
    contractId: 'created-installation',
    provider: providerParty,
    user: 'customer-party',
    meta: installMeta,
    numLicensesCreated: 0,
    licenseNum: null,
  });
  expect(query).toHaveBeenCalledTimes(1);
  expect(query).toHaveBeenCalledWith(
    'SELECT contract_id, payload FROM active($1) WHERE contract_id = $2',
    ['quickstart-licensing:Licensing.AppInstall:AppInstallRequest', contractId],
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
            templateId: AppInstallRequest.templateId,
            contractId,
            choice: AppInstallRequest.AppInstallRequest_Accept.choiceName,
            choiceArgument: {
              installMeta: { values: installMeta.data },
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
});

test('Requires authentication and AppProvider authorization before reading or exercising the request', async () => {
  /** Supplies an active request for a customer and the configured provider. */
  const { app, login, register, query, post } = setup([
    requestRow(contractId, providerParty, 'customer-party'),
  ]);
  /** Creates the customer login using the normal tenant registration flow. */
  const provider = await login('app-provider');
  await register(provider, 'customer', 'customer-party');
  /** Authenticates as a customer with no AppProvider role. */
  const customer = await login('customer');
  /** Sends the same acceptance request without any session. */
  const unauthenticated = await app.handle(
    new Request(
      `http://localhost/app-install-requests/${contractId}:accept?commandId=${commandId}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ installMeta, meta: operationMeta }),
      },
    ),
  );
  expect(unauthenticated.status).toBe(401);
  expect(query).not.toHaveBeenCalled();
  /** Attempts acceptance from the authenticated but non-admin customer session. */
  const forbidden = await accept(app, customer);
  expect(forbidden.status).toBe(403);
  expect(query).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

test('Returns not found without submitting when the request is absent or belongs to another provider', async () => {
  /** Uses an empty PQS result to model an archived or unknown request. */
  const missing = setup([]);
  /** Authenticates as AppProvider and requests the absent contract. */
  const provider = await missing.login('app-provider');
  const response = await accept(missing.app, provider);
  expect(response.status).toBe(404);
  expect(missing.post).not.toHaveBeenCalled();

  /** A live request addressed to another provider is not eligible for acceptance here. */
  const foreign = setup([requestRow(contractId, 'other-provider', 'customer-party')]);
  /** Authenticates to exercise the provider-only access check. */
  const foreignProvider = await foreign.login('app-provider');
  const denied = await accept(foreign.app, foreignProvider);
  expect(denied.status).toBe(404);
  expect(foreign.post).not.toHaveBeenCalled();
});

test('Returns 404 when PQS still lists an installation request already accepted on Canton', async () => {
  const { app, login, query, post } = setup([
    requestRow(contractId, providerParty, 'customer-party'),
  ]);
  const provider = await login('app-provider');
  expect((await accept(app, provider)).status).toBe(201);

  // PQS keeps returning the same row while Canton has already consumed the request.
  post.mockRejectedValueOnce({
    code: 'CONTRACT_NOT_FOUND',
    cause: `Contract could not be found with id ${contractId}`,
    context: {},
    errorCategory: 11,
    grpcCodeValue: 5,
  } satisfies JsCantonError);
  // A distinct command ID makes this a new exercise instead of a replay of the first command.
  const secondCommandId = 'second-accept-command';
  const response = await accept(app, provider, contractId, secondCommandId);

  expect(query).toHaveBeenCalledTimes(2);
  expect(post).toHaveBeenCalledTimes(2);
  expect(post.mock.calls[1]?.[1]).toMatchObject({
    commands: {
      commandId: secondCommandId,
      commands: [
        {
          ExerciseCommand: {
            contractId,
            choice: AppInstallRequest.AppInstallRequest_Accept.choiceName,
          },
        },
      ],
    },
  });
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ message: 'Installation request not found' });
});

test.each([
  ['transport failure', new Error('private ledger response details'), {}],
  [
    'Canton rejection',
    {
      code: 'DAML_AUTHORIZATION_ERROR',
      cause: 'private ledger response details',
      context: {},
      errorCategory: 8,
      grpcCodeValue: 7,
    } satisfies JsCantonError,
    { errorCode: 'DAML_AUTHORIZATION_ERROR' },
  ],
])(
  'Logs only safe details when acceptance fails with %s',
  async (_case, failure, expectedFields) => {
    const { app, login, post } = setup([requestRow(contractId, providerParty, 'customer-party')]);
    post.mockRejectedValueOnce(failure);
    const provider = await login('app-provider');
    const logs = captureLogs();
    const response = await accept(app, provider);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: 'Internal Server Error' });
    expect(post).toHaveBeenCalledTimes(1);
    expect(logs('ERROR')).toEqual([
      expect.objectContaining({
        message: 'Processing installation action failed',
        errorName: 'LedgerApiError',
        commandId,
        ...expectedFields,
      }),
    ]);
    expect(JSON.stringify(logs())).not.toContain('private');
  },
);

test('Logs the command and update IDs when the confirmed acceptance result cannot be decoded', async () => {
  const ledgerResponse = exerciseResponse(
    contractId,
    AppInstallRequest.AppInstallRequest_Accept.choiceName,
    {},
  );
  const { app, login } = setup(
    [requestRow(contractId, providerParty, 'customer-party')],
    ledgerResponse,
  );
  const provider = await login('app-provider');
  const logs = captureLogs();
  const response = await accept(app, provider);

  expect(logs('ERROR')).toEqual([
    expect.objectContaining({
      message: 'Processing installation action failed',
      errorName: 'LedgerApiError',
      commandId,
      updateId: ledgerResponse.transaction.updateId,
    }),
  ]);
  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({ message: 'Internal Server Error' });
});

test.each([
  ['missing command ID', undefined, { installMeta, meta: operationMeta }],
  ['whitespace-only command ID', '   ', { installMeta, meta: operationMeta }],
  ['missing operation metadata', commandId, { installMeta }],
  ['null installation metadata', commandId, { installMeta: null, meta: operationMeta }],
  ['numeric metadata map', commandId, { installMeta: { data: 42 }, meta: operationMeta }],
  [
    'nonstring installation metadata value',
    commandId,
    { installMeta: { data: { unexpected: 42 } }, meta: operationMeta },
  ],
  ['nonstring metadata value', commandId, { installMeta, meta: { data: { reason: 42 } } }],
])('Rejects an acceptance with %s before reading PQS', async (_case, queryCommandId, body) => {
  /** Provides an otherwise valid request so schema errors are the only failure. */
  const { app, login, query, post } = setup([
    requestRow(contractId, providerParty, 'customer-party'),
  ]);
  /** Authenticates as AppProvider through the ordinary browser login. */
  const cookie = await login('app-provider');
  /** Constructs the contract action URL with or without its required query command ID. */
  const search =
    queryCommandId === undefined ? '' : `?commandId=${encodeURIComponent(queryCommandId)}`;
  /** Submits the malformed acceptance payload. */
  const response = await app.handle(
    new Request(`http://localhost/app-install-requests/${contractId}:accept${search}`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
  expect(response.status).toBe(400);
  expect(response.headers.get('content-type')).toContain('application/problem+json');
  expect(query).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

test('Returns 404 for an unsupported request action suffix', async () => {
  /** Provides an active request that would be accepted by the supported action. */
  const { app, login, query, post } = setup([
    requestRow(contractId, providerParty, 'customer-party'),
  ]);
  /** Authenticates as AppProvider before trying an unsupported action. */
  const cookie = await login('app-provider');
  /** Calls a suffix that must not dispatch the accept choice. */
  const response = await app.handle(
    new Request(
      `http://localhost/app-install-requests/${contractId}:accept-extra?commandId=${commandId}`,
      {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ installMeta, meta: operationMeta }),
      },
    ),
  );
  expect(response.status).toBe(404);
  expect(query).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

test('Normalizes empty choice metadata to empty values', async () => {
  /** Supplies an eligible request and captures the choice sent to the ledger. */
  const { app, login, post } = setup([requestRow(contractId, providerParty, 'customer-party')]);
  /** Authenticates as AppProvider and submits empty metadata objects. */
  const cookie = await login('app-provider');
  const response = await app.handle(
    new Request(
      `http://localhost/app-install-requests/${contractId}:accept?commandId=${commandId}`,
      {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ installMeta: {}, meta: {} }),
      },
    ),
  );
  expect(response.status).toBe(201);
  expect(post).toHaveBeenCalledTimes(1);
  const body = post.mock.calls[0]?.[1] as {
    commands: { commands: { ExerciseCommand: { choiceArgument: unknown } }[] };
  };
  expect(body.commands.commands[0]?.ExerciseCommand.choiceArgument).toEqual({
    installMeta: { values: {} },
    meta: { values: {} },
  });
});

test('Rejects a request as AppProvider and returns an empty response', async () => {
  const { app, login, query, post } = setup(
    [requestRow(contractId, providerParty, 'customer-party')],
    rejectResponse,
  );
  const response = await reject(app, await login('app-provider'));

  expect(response.status).toBe(204);
  expect(await response.text()).toBe('');
  expect(query).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledTimes(1);
  expect(post.mock.calls[0]?.[1]).toMatchObject({
    commands: {
      commandId,
      actAs: [providerParty],
      readAs: [providerParty],
      commands: [
        {
          ExerciseCommand: {
            templateId: AppInstallRequest.templateId,
            contractId,
            choice: AppInstallRequest.AppInstallRequest_Reject.choiceName,
            choiceArgument: { meta: { values: operationMeta.data } },
          },
        },
      ],
    },
  });
});

test('Rejects a request even when the unused installMeta field is malformed', async () => {
  const { app, login, post } = setup(
    [requestRow(contractId, providerParty, 'customer-party')],
    rejectResponse,
  );
  const provider = await login('app-provider');
  const body = { meta: operationMeta, installMeta: { data: { unexpected: 42 } } };

  const response = await reject(app, provider, contractId, body);

  expect(response.status).toBe(204);
  expect(post).toHaveBeenCalledTimes(1);
  expect(post.mock.calls[0]?.[1]).toMatchObject({
    commands: {
      commands: [
        {
          ExerciseCommand: {
            contractId,
            choice: AppInstallRequest.AppInstallRequest_Reject.choiceName,
          },
        },
      ],
    },
  });
});

test('Returns 400 for a rejection with a numeric metadata map before reading PQS', async () => {
  const { app, login, query, post } = setup([
    requestRow(contractId, providerParty, 'customer-party'),
  ]);
  const response = await reject(app, await login('app-provider'), contractId, {
    meta: { data: 42 },
  });

  expect(response.status).toBe(400);
  expect(response.headers.get('content-type')).toContain('application/problem+json');
  expect(query).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

test('Does not query PQS for a customer rejection and returns not found for absent or foreign requests', async () => {
  const unauthorized = setup([requestRow(contractId, providerParty, 'customer-party')]);
  const provider = await unauthorized.login('app-provider');
  await unauthorized.register(provider, 'customer', 'customer-party');
  const customer = await unauthorized.login('customer');
  expect((await reject(unauthorized.app, customer)).status).toBe(403);
  expect(unauthorized.query).not.toHaveBeenCalled();
  expect(unauthorized.post).not.toHaveBeenCalled();

  const missing = setup([]);
  expect((await reject(missing.app, await missing.login('app-provider'))).status).toBe(404);
  expect(missing.post).not.toHaveBeenCalled();

  const foreign = setup([requestRow(contractId, 'other-provider', 'customer-party')]);
  expect((await reject(foreign.app, await foreign.login('app-provider'))).status).toBe(404);
  expect(foreign.post).not.toHaveBeenCalled();
});
