import { beforeAll, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { ContractId } from '@daml/types';
import { Pool } from 'pg';
import {
  AllocationRequest,
  type AllocationRequestView,
} from '../build/generated-daml-bindings/splice-api-token-allocation-request-v2-1.0.0/lib/Splice/Api/Token/AllocationRequestV2/module';
import {
  Allocation,
  type AllocationSpecification,
  type SettlementInfo,
} from '../build/generated-daml-bindings/splice-api-token-allocation-v2-1.0.0/lib/Splice/Api/Token/AllocationV2/module';
import { createApp } from '../src/app';
import { readApplicationConfig } from '../src/config/application';
import { readPostgresConfig } from '../src/config/postgres';
import {
  AppInstall,
  AppInstallRequest,
  License,
  LicenseRenewalRequest,
} from '../src/daml/licensing';
import { createLedgerClient } from '../src/integrations/ledger/client';
import { connectLedger } from '../src/integrations/ledger/connect';
import { exerciseChoice } from '../src/integrations/ledger/exercise';
import { createStaticTokenProvider } from '../src/integrations/ledger/token-provider';
import { findActiveById, listActive, listActiveByKey } from '../src/integrations/pqs/contracts';
import { createTokenRegistry } from '../src/integrations/token-registry/client';
import { createAppInstallRequest } from '../src/modules/app-installations';
import { findActiveLicenses } from '../src/modules/licenses';
import { completeLicenseRenewal } from '../src/modules/licenses/complete-renewal';
import { waitForPqs } from './fixtures/pqs';

const TEST_TIMEOUT_MS = 30_000;
// Participant ingestion can lag behind confirmation on the submitting participant.
const VISIBILITY_TIMEOUT_MS = 10_000;
const VISIBILITY_POLL_INTERVAL_MS = 100;
const PQS_STARTUP_TIMEOUT_MS = 120_000;
const PQS_VISIBILITY_TIMEOUT_MS = 30_000;
const GRPC_PERMISSION_DENIED = 7;
const GRPC_NOT_FOUND = 5;
let provider: Awaited<ReturnType<typeof connectLedger>>;
let user: typeof provider;
let providerParty: string;
let userParty: string;

// Every command and query uses real OAuth identities, participants and generated bindings.
beforeAll(async () => {
  providerParty = readApplicationConfig().appProvider.partyId;
  provider = await connectLedger();
  const {
    APP_USER_LEDGER_API_URL: url,
    APP_USER_PARTY: party,
    APP_USER_TOKEN: token,
    APP_USER_LEDGER_USER_ID: ledgerUserId,
  } = process.env;
  if (!url || !party || !token || !ledgerUserId)
    throw new Error('Missing integration App User identity');
  userParty = party;
  const client = await createLedgerClient({
    baseUrl: new URL(url),
    accessTokenProvider: createStaticTokenProvider({ token, ledgerUserId }),
  });
  user = { client, ledgerUserId };
}, TEST_TIMEOUT_MS);

/**
 * Returns active created events for a template visible to a party at the supplied
 * offset, defaulting to the current ledger end.
 */
async function snapshot(
  connection: typeof provider,
  party: string,
  templateId: string,
  atOffset?: number,
) {
  const offset = atOffset ?? (await connection.client.get('/v2/state/ledger-end')).offset;
  if (offset === undefined) throw new Error('Ledger API did not return a ledger-end offset');
  const contracts = await connection.client.post('/v2/state/active-contracts', {
    activeAtOffset: offset,
    eventFormat: {
      filtersByParty: {
        [party]: {
          cumulative: [{ identifierFilter: { TemplateFilter: { value: { templateId } } } }],
        },
      },
      verbose: false,
    },
  });
  return contracts.flatMap(({ contractEntry }) =>
    contractEntry && 'JsActiveContract' in contractEntry
      ? [contractEntry.JsActiveContract.createdEvent]
      : [],
  );
}

// Only wait for updates that PQS indexes. The global ledger end also counts other updates.
async function waitForActivePqsContracts(
  pool: Pool,
  contractIds: string[],
  timeoutMs = PQS_VISIBILITY_TIMEOUT_MS,
) {
  await waitForPqs(
    `active contracts ${contractIds.join(', ')}`,
    async () => {
      // An active contract may also appear through one or more interface views.
      const { rows } = await pool.query(
        'SELECT DISTINCT contract_id FROM active() WHERE contract_id = ANY($1::text[])',
        [contractIds],
      );
      return rows.length === contractIds.length;
    },
    { timeoutMs, pollIntervalMs: VISIBILITY_POLL_INTERVAL_MS, retrySchemaErrors: 'standard' },
  );
}

/** Submits an installation request as the App User and waits until the App Provider can see it. */
async function createRequest() {
  const tag = randomUUID();
  const confirmation = await createAppInstallRequest(
    user,
    {
      provider: providerParty,
      user: userParty,
      meta: { values: { integrationTest: tag } },
    },
    randomUUID(),
  );
  const contracts = await snapshot(
    user,
    userParty,
    AppInstallRequest.templateId,
    confirmation.completionOffset,
  );
  const matching = contracts.filter(
    (event) =>
      AppInstallRequest.decoder.runWithException(event.createArgument).meta.values
        .integrationTest === tag,
  );
  expect(matching).toHaveLength(1);
  const contractId = ContractId(AppInstallRequest).decoder.runWithException(matching[0].contractId);

  const deadline = Date.now() + VISIBILITY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const visible = await snapshot(provider, providerParty, AppInstallRequest.templateId);
    if (visible.some((event) => event.contractId === contractId)) return contractId;
    await Bun.sleep(VISIBILITY_POLL_INTERVAL_MS);
  }
  throw new Error('Installation request did not become visible to the App Provider');
}

test('Lists only the licenses visible to each tenant over HTTP against LocalNet PQS', async () => {
  const { LEDGER_API_URL: ledgerUrl, APP_PROVIDER_PARTICIPANT_ADMIN_TOKEN: token } = process.env;
  if (!ledgerUrl || !token) throw new Error('Missing integration App Provider administrator');
  const adminClient = await createLedgerClient({
    baseUrl: new URL(ledgerUrl),
    accessTokenProvider: createStaticTokenProvider({ token, ledgerUserId: '' }),
  });
  const { user: adminUser } = await adminClient.get('/v2/authenticated-user');
  if (!adminUser?.id) throw new Error('Ledger API did not identify the fixture administrator');
  const admin = { client: adminClient, ledgerUserId: adminUser.id };
  const tag = randomUUID();

  async function allocateParty(name: string, userId?: string) {
    const { partyDetails } = await admin.client.post('/v2/parties', {
      partyIdHint: `license-visibility-${name}-${tag}`,
      userId,
    });
    return partyDetails.party;
  }

  async function issueLicense(customer: string) {
    const { completionOffset } = await createAppInstallRequest(
      admin,
      { provider: providerParty, user: customer, meta: { values: {} } },
      randomUUID(),
    );
    const [request] = await snapshot(
      admin,
      customer,
      AppInstallRequest.templateId,
      completionOffset,
    );
    if (!request) throw new Error('The fixture installation request is missing');
    const installId = await exerciseChoice(provider, {
      contractId: ContractId(AppInstallRequest).decoder.runWithException(request.contractId),
      choice: AppInstallRequest.AppInstallRequest_Accept,
      argument: { installMeta: { values: {} }, meta: { values: {} } },
      commandId: randomUUID(),
      actAs: [providerParty],
    });
    const { licenseId } = await exerciseChoice(provider, {
      contractId: installId,
      choice: AppInstall.AppInstall_CreateLicense,
      argument: { uuid: randomUUID(), params: { meta: { values: {} } } },
      commandId: randomUUID(),
      actAs: [providerParty],
    });
    return licenseId.toString();
  }

  const customerA = await allocateParty('customer-a', admin.ledgerUserId);
  const customerB = await allocateParty('customer-b', admin.ledgerUserId);
  const outsider = await allocateParty('outsider');
  const licenseA = await issueLicense(customerA);
  const licenseB = await issueLicense(customerB);

  const pqs = new Pool(readPostgresConfig());
  const application = readApplicationConfig({ ...process.env, AUTH_MODE: 'shared-secret' });
  const app = createApp({ ledger: provider, application, pqs }, { port: 0, apiDocsEnabled: false });
  try {
    // Wait for both fixtures independently of the endpoint whose party filter is under test.
    await waitForActivePqsContracts(pqs, [licenseA, licenseB], PQS_STARTUP_TIMEOUT_MS);
    app.listen({ hostname: '127.0.0.1', port: 0 });
    const origin = app.server?.url;
    if (!origin) throw new Error('The backend did not start listening');

    async function login(username: string) {
      const response = await fetch(new URL('/login', origin), {
        method: 'POST',
        body: new URLSearchParams({ username }),
        redirect: 'manual',
      });
      expect(response.status).toBe(302);
      const cookie = response.headers.get('set-cookie')?.split(';')[0];
      if (!cookie?.startsWith('JSESSIONID=')) throw new Error('Login did not issue a session');
      return cookie;
    }

    async function listLicenseIds(cookie: string) {
      const response = await fetch(new URL('/licenses', origin), { headers: { cookie } });
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toMatch(/^application\/json\b/);
      return ((await response.json()) as { contractId: string }[]).map(
        ({ contractId }) => contractId,
      );
    }

    const providerCookie = await login('app-provider');
    expect(await listLicenseIds(providerCookie)).toEqual(
      expect.arrayContaining([licenseA, licenseB]),
    );

    const cases = [
      { username: 'customer-a', partyId: customerA, expected: [licenseA] },
      { username: 'customer-b', partyId: customerB, expected: [licenseB] },
      { username: 'outsider', partyId: outsider, expected: [] },
    ];
    for (const { username, partyId, expected } of cases) {
      const registration = await fetch(new URL('/admin/tenant-registrations', origin), {
        method: 'POST',
        headers: { cookie: providerCookie, 'content-type': 'application/json' },
        body: JSON.stringify({ tenantId: username, partyId, users: [username] }),
      });
      expect(registration.status).toBe(201);
      expect(await listLicenseIds(await login(username))).toEqual(expected);
    }
  } finally {
    try {
      if (app.server) await app.stop();
    } finally {
      await pqs.end();
    }
  }
}, 180_000);

test('Creates a keyed license and permits renewal requests sharing the same key', async () => {
  const requestId = await createRequest();
  const installMeta = { values: { integrationTest: randomUUID() } };
  const installId = await exerciseChoice(provider, {
    contractId: requestId,
    choice: AppInstallRequest.AppInstallRequest_Accept,
    argument: { installMeta, meta: { values: {} } },
    commandId: randomUUID(),
    actAs: [providerParty],
  });
  expect(installId.toString()).not.toBe('');
  const installations = await snapshot(provider, providerParty, AppInstall.templateId);
  const installed = installations.find((event) => event.contractId === installId);
  expect(installed).toBeDefined();
  expect(AppInstall.decoder.runWithException(installed?.createArgument)).toEqual({
    provider: providerParty,
    user: userParty,
    meta: installMeta,
    numLicensesCreated: '0',
  });
  expect(installed?.signatories.slice().sort()).toEqual([providerParty, userParty].sort());
  const requests = await snapshot(provider, providerParty, AppInstallRequest.templateId);
  expect(requests.some((event) => event.contractId === requestId)).toBe(false);

  const params = { meta: { values: { description: 'Integration license' } } };
  const uuid = randomUUID();
  const created = await exerciseChoice(provider, {
    contractId: installId,
    choice: AppInstall.AppInstall_CreateLicense,
    argument: { uuid, params },
    commandId: randomUUID(),
    actAs: [providerParty],
  });
  expect(created.installId).not.toBe(installId);
  expect(created.licenseId.toString()).not.toBe('');
  const updated = await snapshot(provider, providerParty, AppInstall.templateId);
  expect(updated.some((event) => event.contractId === installId)).toBe(false);
  const replacement = updated.find((event) => event.contractId === created.installId);
  expect(AppInstall.decoder.runWithException(replacement?.createArgument)).toEqual({
    provider: providerParty,
    user: userParty,
    meta: installMeta,
    numLicensesCreated: '1',
  });
  const licenses = await snapshot(provider, providerParty, License.templateId);
  const license = licenses.find((event) => event.contractId === created.licenseId);
  const payload = License.decoder.runWithException(license?.createArgument);
  expect(payload.provider).toBe(providerParty);
  expect(payload.user).toBe(userParty);
  expect(payload.params).toEqual(params);
  expect(payload.licenseNum).toBe('1');
  expect(payload.uuid).toBe(uuid);
  expect(license?.signatories.slice().sort()).toEqual([providerParty, userParty].sort());
  expect(License.keyDecoder.runWithException(license?.contractKey)).toEqual({
    provider: providerParty,
    user: userParty,
    uuid: payload.uuid,
  });

  const pqs = new Pool(readPostgresConfig());
  try {
    // The first indexed test contract also proves PQS has caught up with onboarding.
    await waitForActivePqsContracts(pqs, [created.licenseId], PQS_STARTUP_TIMEOUT_MS);
    const licenseKey = { provider: providerParty, user: userParty, uuid: payload.uuid };
    let activeLicenses = await listActiveByKey(pqs, License, licenseKey);
    const pqsLicense = activeLicenses.find(({ contractId }) => contractId === created.licenseId);
    expect(pqsLicense?.payload).toEqual(payload);

    const renewalArgument = {
      requestId: randomUUID(),
      licenseFeeInstrumentId: { admin: providerParty, id: 'test-instrument' },
      licenseFeeAmount: '1.0000000000',
      licenseExtensionDuration: { microseconds: '86400000000' },
      requestedAt: payload.expiresAt,
      settleBefore: new Date(Date.now() + 7_200_000).toISOString(),
      description: 'Contract key integration',
    };
    const renewalIds: ContractId<LicenseRenewalRequest>[] = [];
    for (let i = 0; i < 2; i++) {
      renewalIds.push(
        await exerciseChoice(provider, {
          contractId: created.licenseId,
          choice: License.License_Renew,
          argument: renewalArgument,
          commandId: randomUUID(),
          actAs: [providerParty],
        }),
      );
    }
    const renewals = await snapshot(provider, providerParty, LicenseRenewalRequest.templateId);
    const matchingRenewals = renewals.filter((event) =>
      renewalIds.includes(
        ContractId(LicenseRenewalRequest).decoder.runWithException(event.contractId),
      ),
    );
    expect(matchingRenewals).toHaveLength(2);
    for (const event of matchingRenewals) {
      expect(LicenseRenewalRequest.keyDecoder.runWithException(event.contractKey)).toEqual({
        provider: providerParty,
        user: userParty,
        requestId: renewalArgument.requestId,
      });
    }

    const renewalKey = {
      provider: providerParty,
      user: userParty,
      requestId: renewalArgument.requestId,
    };
    await waitForActivePqsContracts(pqs, renewalIds);
    const activeRenewals = await listActiveByKey(pqs, LicenseRenewalRequest, renewalKey);
    expect(activeRenewals.map(({ contractId }) => contractId.toString()).sort()).toEqual(
      renewalIds.map(String).sort(),
    );

    const joinedLicenses = await findActiveLicenses(pqs, providerParty);
    const joinedLicense = joinedLicenses.find(
      ({ license }) => license.contractId === created.licenseId,
    );
    expect(joinedLicense?.license.payload).toEqual(payload);
    expect(joinedLicense?.renewals.map(({ renewal }) => String(renewal.contractId)).sort()).toEqual(
      renewalIds.map(String).sort(),
    );
    expect(joinedLicense?.renewals.every(({ allocationCid }) => allocationCid === undefined)).toBe(
      true,
    );

    const interfaceContract = await findActiveById(pqs, AllocationRequest, renewalIds[0]);
    const meta = {
      values: {
        'splice.lfdecentralizedtrust.org/reason': renewalArgument.description,
        'cn-quickstart.example.org/licenseNum': '1',
        'cn-quickstart.example.org/uuid': payload.uuid,
      },
    };
    expect(interfaceContract?.contractId.toString()).toBe(renewalIds[0].toString());
    const renewal = activeRenewals.find(({ contractId }) => contractId === renewalIds[0]);
    if (!renewal) throw new Error('Active renewal missing from PQS');
    const allocationRequest: AllocationRequestView | undefined = interfaceContract?.payload;
    expect(allocationRequest?.originalRequestCid).toBeNull();
    expect(allocationRequest?.settlement).toMatchObject({
      executors: [providerParty],
      id: renewalArgument.requestId,
      meta,
    });
    expect(String(allocationRequest?.settlement.cid)).toBe(
      String(renewal.payload.settlementReference),
    );
    expect(allocationRequest?.allocations).toEqual([
      {
        admin: providerParty,
        authorizer: { owner: userParty, provider: null, id: '' },
        transferLegSides: [
          {
            transferLegId: 'licenseFeePayment',
            side: 'SenderSide',
            otherside: { owner: providerParty, provider: null, id: '' },
            amount: renewal.payload.licenseFeeAmount,
            instrumentId: renewalArgument.licenseFeeInstrumentId.id,
            meta,
          },
        ],
        settlementDeadline: renewal.payload.settleBefore,
        nextIterationFunding: null,
        committed: false,
        meta: { values: {} },
      },
    ]);
    expect(allocationRequest).toMatchObject({
      requestedAt: renewal.payload.requestedAt,
      settleAt: null,
      meta,
    });
    const interfaceContracts = await listActive(pqs, AllocationRequest);
    expect(
      interfaceContracts
        .filter(({ contractId }) => renewalIds.some((id) => id === contractId.toString()))
        .map(({ contractId }) => contractId.toString())
        .sort(),
    ).toEqual(renewalIds.map(String).sort());
    expect(await findActiveById(pqs, AllocationRequest, created.licenseId)).toBeUndefined();

    const application = readApplicationConfig({ ...process.env, AUTH_MODE: 'shared-secret' });
    const app = createApp(
      { ledger: provider, application, pqs },
      { port: 8081, apiDocsEnabled: false },
    );
    const login = await app.handle(
      new Request('http://localhost/login', {
        method: 'POST',
        body: new URLSearchParams({ username: 'app-provider' }),
      }),
    );
    expect(login.status).toBe(302);
    const cookie = login.headers.get('set-cookie')?.split(';')[0];
    if (!cookie?.startsWith('JSESSIONID=')) throw new Error('Login did not issue a session');

    const withdraw = (contractId: string) =>
      app.handle(
        new Request(
          `http://localhost/license-renewal-requests/${encodeURIComponent(contractId)}:withdraw?commandId=${randomUUID()}`,
          { method: 'POST', headers: { cookie } },
        ),
      );
    const withdrawResponse = await withdraw(renewalIds[0]);
    expect(withdrawResponse.status).toBe(204);
    expect(await withdrawResponse.text()).toBe('');

    await waitForPqs('withdrawn renewal request', async () => {
      return (
        (await findActiveById(pqs, AllocationRequest, renewalIds[0])) === undefined &&
        (await findActiveById(pqs, LicenseRenewalRequest, renewalIds[0])) === undefined
      );
    });
    expect(
      (await findActiveById(pqs, AllocationRequest, renewalIds[1]))?.contractId.toString(),
    ).toBe(renewalIds[1].toString());
    expect(await findActiveById(pqs, License, created.licenseId)).toBeDefined();

    const repeatedWithdraw = await withdraw(renewalIds[0]);
    expect(repeatedWithdraw.status).toBe(404);

    const afterWithdrawal = (await findActiveLicenses(pqs, providerParty)).find(
      ({ license }) => license.contractId === created.licenseId,
    );
    expect(afterWithdrawal?.renewals.map(({ renewal }) => String(renewal.contractId))).toEqual([
      String(renewalIds[1]),
    ]);

    const requestToAccept = await findActiveById(pqs, AllocationRequest, renewalIds[1]);
    expect(requestToAccept?.payload.originalRequestCid).toBeNull();
    await exerciseChoice(user, {
      contractId: LicenseRenewalRequest.toInterface(AllocationRequest, renewalIds[1]),
      choice: AllocationRequest.AllocationRequest_Accept,
      argument: {
        actors: [userParty],
        extraArgs: { context: { values: {} }, meta: { values: {} } },
      },
      commandId: randomUUID(),
      actAs: [userParty],
    });
    // Acceptance replaces the request. Wait for PQS to index the transaction on the provider.
    const acceptanceDeadline = Date.now() + PQS_VISIBILITY_TIMEOUT_MS;
    const acceptedRequest = async () =>
      (await listActiveByKey(pqs, LicenseRenewalRequest, renewalKey)).find(
        ({ payload }) => String(payload.originalRequestCid) === String(renewalIds[1]),
      );
    let accepted = await acceptedRequest();
    while (!accepted && Date.now() < acceptanceDeadline) {
      await Bun.sleep(VISIBILITY_POLL_INTERVAL_MS);
      accepted = await acceptedRequest();
    }
    if (!accepted) throw new Error('Accepted renewal request replacement missing from PQS');
    expect(accepted.contractId).not.toBe(renewalIds[1]);

    let acceptedView = await findActiveById(pqs, AllocationRequest, accepted.contractId);
    while (!acceptedView && Date.now() < acceptanceDeadline) {
      await Bun.sleep(VISIBILITY_POLL_INTERVAL_MS);
      acceptedView = await findActiveById(pqs, AllocationRequest, accepted.contractId);
    }
    if (!acceptedView) throw new Error('Accepted renewal allocation request view missing from PQS');
    expect(acceptedView.payload.originalRequestCid?.toString()).toBe(renewalIds[1].toString());
    expect(await findActiveById(pqs, AllocationRequest, renewalIds[1])).toBeUndefined();
    const afterAccept = (await findActiveLicenses(pqs, providerParty)).find(
      ({ license }) => license.contractId === created.licenseId,
    );
    expect(
      afterAccept?.renewals.map(({ renewal, allocationCid }) => [
        renewal.contractId,
        allocationCid,
      ]),
    ).toEqual([[accepted.contractId, undefined]]);

    expect((await withdraw(renewalIds[1])).status).toBe(404);
    expect((await withdraw(accepted.contractId)).status).toBe(204);
    await waitForPqs(
      'withdrawn replacement of the accepted renewal request',
      async () => (await findActiveById(pqs, AllocationRequest, accepted.contractId)) === undefined,
    );

    await exerciseChoice(provider, {
      contractId: created.licenseId,
      choice: License.License_Expire,
      argument: { actor: providerParty, meta: { values: {} } },
      commandId: randomUUID(),
      actAs: [providerParty],
    });
    const archiveDeadline = Date.now() + PQS_VISIBILITY_TIMEOUT_MS;
    activeLicenses = await listActiveByKey(pqs, License, licenseKey);
    while (
      activeLicenses.some(({ contractId }) => contractId === created.licenseId) &&
      Date.now() < archiveDeadline
    ) {
      await Bun.sleep(VISIBILITY_POLL_INTERVAL_MS);
      activeLicenses = await listActiveByKey(pqs, License, licenseKey);
    }
    expect(activeLicenses.some(({ contractId }) => contractId === created.licenseId)).toBe(false);
    const remainingLicenses = await findActiveLicenses(pqs, providerParty);
    expect(remainingLicenses.some(({ license }) => license.contractId === created.licenseId)).toBe(
      false,
    );
  } finally {
    await pqs.end();
  }
}, 240_000);

test(
  'Rejects an installation request and decodes the unit result',
  async () => {
    const contractId = await createRequest();
    const result = await exerciseChoice(provider, {
      contractId,
      choice: AppInstallRequest.AppInstallRequest_Reject,
      argument: { meta: { values: {} } },
      commandId: randomUUID(),
      actAs: [providerParty],
    });
    expect(result).toEqual({});
    const remaining = await snapshot(provider, providerParty, AppInstallRequest.templateId);
    expect(remaining.some((event) => event.contractId === contractId)).toBe(false);
  },
  TEST_TIMEOUT_MS,
);

test(
  'Rejects a submission when the token cannot ActAs the App Provider',
  async () => {
    const contractId = await createRequest();
    const commandId = randomUUID();
    await expect(
      exerciseChoice(user, {
        contractId,
        choice: AppInstallRequest.AppInstallRequest_Accept,
        argument: { installMeta: { values: {} }, meta: { values: {} } },
        commandId,
        actAs: [providerParty],
      }),
    ).rejects.toMatchObject({
      name: 'LedgerApiError',
      commandId,
      updateId: undefined,
      cause: { grpcCodeValue: GRPC_PERMISSION_DENIED },
    });
    const remaining = await snapshot(provider, providerParty, AppInstallRequest.templateId);
    expect(remaining.some((event) => event.contractId === contractId)).toBe(true);
  },
  TEST_TIMEOUT_MS,
);

test(
  'Rejects exercising a request that has already been archived',
  async () => {
    const contractId = await createRequest();
    await exerciseChoice(provider, {
      contractId,
      choice: AppInstallRequest.AppInstallRequest_Reject,
      argument: { meta: { values: {} } },
      commandId: randomUUID(),
      actAs: [providerParty],
    });
    const commandId = randomUUID();
    await expect(
      exerciseChoice(provider, {
        contractId,
        choice: AppInstallRequest.AppInstallRequest_Accept,
        argument: { installMeta: { values: {} }, meta: { values: {} } },
        commandId,
        actAs: [providerParty],
      }),
    ).rejects.toMatchObject({
      name: 'LedgerApiError',
      commandId,
      updateId: undefined,
      cause: { grpcCodeValue: GRPC_NOT_FOUND, code: 'CONTRACT_NOT_FOUND' },
    });
  },
  TEST_TIMEOUT_MS,
);

test(
  'Rejects an App User exercising a choice controlled by the App Provider',
  async () => {
    const contractId = await createRequest();
    const commandId = randomUUID();
    await expect(
      exerciseChoice(user, {
        contractId,
        choice: AppInstallRequest.AppInstallRequest_Accept,
        argument: { installMeta: { values: {} }, meta: { values: {} } },
        commandId,
        actAs: [userParty],
      }),
    ).rejects.toMatchObject({
      name: 'LedgerApiError',
      commandId,
      updateId: undefined,
      cause: { code: 'DAML_AUTHORIZATION_ERROR' },
    });
    const remaining = await snapshot(provider, providerParty, AppInstallRequest.templateId);
    expect(remaining.some((event) => event.contractId === contractId)).toBe(true);
  },
  TEST_TIMEOUT_MS,
);

async function tokenApi<T = unknown>(
  baseUrl: string,
  path: string,
  body?: object,
  token?: string,
): Promise<T> {
  const deadline = Date.now() + 60_000;
  let retryDelay = 500;
  while (true) {
    const response = await fetch(new URL(path, baseUrl), {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(Math.max(1, Math.min(30_000, deadline - Date.now()))),
    });
    // Wallets can be busy buying traffic or processing an allocation. Mutation bodies
    // carry stable tap command IDs or settlement references so retries are deduplicated.
    if (response.status === 429 && Date.now() + retryDelay < deadline) {
      await response.body?.cancel();
      await Bun.sleep(retryDelay);
      retryDelay = Math.min(retryDelay * 2, 5_000);
      continue;
    }
    if (!response.ok)
      throw new Error(`Token API ${path} failed (${response.status}): ${await response.text()}`);
    return response.json() as Promise<T>;
  }
}

// The wallet encodes time as epoch microseconds; Date.parse truncates sub-millisecond digits.
function epochMicros(timestamp: string): number {
  const fraction = timestamp.match(/\.(\d+)Z$/)?.[1] ?? '';
  return Date.parse(timestamp) * 1000 + Number(fraction.padEnd(6, '0').slice(3, 6));
}

function toWalletAllocationV2Request(
  settlement: SettlementInfo,
  allocation: AllocationSpecification,
) {
  return {
    settlement: {
      executors: settlement.executors,
      settlement_ref: { id: settlement.id, cid: settlement.cid },
      meta: settlement.meta.values,
      ...(allocation.settlementDeadline
        ? { settlement_deadline: epochMicros(allocation.settlementDeadline) }
        : {}),
    },
    transfer_leg_sides: allocation.transferLegSides.map((side) => ({
      transfer_leg_id: side.transferLegId,
      amount: side.amount,
      otherside: side.otherside.owner,
      side: side.side === 'SenderSide' ? 'SENDERSIDE' : 'RECEIVERSIDE',
      meta: side.meta.values,
    })),
    committed: allocation.committed,
    meta: allocation.meta.values,
    ...(allocation.nextIterationFunding
      ? { next_iteration_funding: allocation.nextIterationFunding }
      : {}),
  };
}

async function settleWalletRenewal(authMode: 'shared-secret' | 'oauth2') {
  const walletUrl = process.env.APP_USER_WALLET_API_URL;
  const registry = createTokenRegistry();
  const token = process.env.APP_USER_TOKEN;
  if (!walletUrl || !token) throw new Error('Missing integration wallet settings');

  const requestId = await createRequest();
  const installId = await exerciseChoice(provider, {
    contractId: requestId,
    choice: AppInstallRequest.AppInstallRequest_Accept,
    argument: { installMeta: { values: {} }, meta: { values: {} } },
    commandId: randomUUID(),
    actAs: [providerParty],
  });
  const { licenseId } = await exerciseChoice(provider, {
    contractId: installId,
    choice: AppInstall.AppInstall_CreateLicense,
    argument: {
      uuid: randomUUID(),
      params: { meta: { values: { integrationTest: randomUUID() } } },
    },
    commandId: randomUUID(),
    actAs: [providerParty],
  });
  const pqs = new Pool(readPostgresConfig());
  try {
    await waitForActivePqsContracts(pqs, [licenseId]);
    const original = await findActiveById(pqs, License, licenseId);
    expect(original).toBeDefined();
    if (!original) throw new Error('Created license missing from PQS');
    const application = readApplicationConfig({ ...process.env, AUTH_MODE: authMode });
    const app = createApp(
      { ledger: provider, application, pqs, registry },
      { port: 8081, apiDocsEnabled: false },
    );
    const origin = application.oidc?.publicOrigin ?? 'http://localhost';
    const authHeaders = new Headers();
    if (authMode === 'oauth2') {
      const adminToken = process.env.APP_PROVIDER_PARTICIPANT_ADMIN_TOKEN;
      if (!adminToken) throw new Error('Missing integration AppProvider administrator token');
      authHeaders.set('authorization', `Bearer ${adminToken}`);
    } else {
      const login = await app.handle(
        new Request(`${origin}/login`, {
          method: 'POST',
          body: new URLSearchParams({ username: 'app-provider' }),
        }),
      );
      expect(login.status).toBe(302);
      const cookie = login.headers.get('set-cookie')?.split(';')[0];
      if (!cookie?.startsWith('JSESSIONID=')) throw new Error('Login did not issue a session');
      authHeaders.set('cookie', cookie);
    }
    const jsonHeaders = new Headers(authHeaders);
    jsonHeaders.set('content-type', 'application/json');

    const renewalDescription = `HTTP renewal integration ${randomUUID()}`;
    const renewalStartedAt = Date.now();
    const renewalCommandId = randomUUID();
    const renewalResponse = await app.handle(
      new Request(
        `${origin}/licenses/${encodeURIComponent(licenseId)}:renew?commandId=${renewalCommandId}`,
        {
          method: 'POST',
          headers: jsonHeaders,
          body: JSON.stringify({
            licenseFeeCc: 1.25,
            licenseExtensionDuration: 'P1D',
            settleBeforeDuration: 'PT2H',
            description: renewalDescription,
          }),
        },
      ),
    );
    expect(renewalResponse.status).toBe(201);
    expect(await renewalResponse.text()).toBe('');

    await waitForPqs(`renewal request ${renewalDescription}`, async () => {
      const licenses = await findActiveLicenses(pqs, providerParty);
      return licenses.some(
        ({ license, renewals }) =>
          license.contractId === licenseId &&
          renewals.some(({ renewal }) => renewal.payload.description === renewalDescription),
      );
    });
    const requestedRenewal = (await findActiveLicenses(pqs, providerParty))
      .find(({ license }) => license.contractId === licenseId)
      ?.renewals.find(({ renewal }) => renewal.payload.description === renewalDescription);
    if (!requestedRenewal) throw new Error('Renewal request missing from PQS after HTTP response');
    const expectedRequestedAt = requestedRenewal.renewal.payload.requestedAt;
    const expectedSettleBefore = requestedRenewal.renewal.payload.settleBefore;
    expect(requestedRenewal.renewal.payload.licenseFeeAmount).toBe('1.2500000000');
    expect(requestedRenewal.renewal.payload.licenseExtensionDuration.microseconds).toBe(
      '86400000000',
    );
    expect(Date.parse(expectedRequestedAt)).toBeGreaterThanOrEqual(renewalStartedAt - 1_000);
    expect(Date.parse(expectedRequestedAt)).toBeLessThanOrEqual(Date.now());
    expect(Date.parse(expectedSettleBefore) - Date.parse(expectedRequestedAt)).toBe(7_200_000);

    const licensesResponse = await app.handle(
      new Request(`${origin}/licenses`, { headers: authHeaders }),
    );
    expect(licensesResponse.status).toBe(200);
    const licensesBody = (await licensesResponse.json()) as Array<{
      contractId: string;
      renewalRequests: Array<{
        licenseFeeAmount: number;
        licenseExtensionDuration: string;
        requestedAt: string;
        settleBefore: string;
        description: string;
        requestId: string;
      }>;
    }>;
    const licenseResponse = licensesBody.find(({ contractId }) => contractId === licenseId);
    const renewalResponseBody = licenseResponse?.renewalRequests.find(
      ({ description }) => description === renewalDescription,
    );
    expect(renewalResponseBody).toMatchObject({
      licenseFeeAmount: 1.25,
      licenseExtensionDuration: '1 days',
      requestedAt: expectedRequestedAt,
      settleBefore: expectedSettleBefore,
      description: renewalDescription,
    });
    expect(renewalResponseBody?.requestId).toEqual(expect.any(String));

    const renewalId = requestedRenewal.renewal.contractId;
    const terms = requestedRenewal.renewal.payload;
    const siblingId = await exerciseChoice(provider, {
      contractId: licenseId,
      choice: License.License_Renew,
      argument: {
        requestId: terms.requestId,
        licenseFeeInstrumentId: terms.licenseFeeInstrumentId,
        licenseFeeAmount: terms.licenseFeeAmount,
        licenseExtensionDuration: terms.licenseExtensionDuration,
        requestedAt: terms.requestedAt,
        settleBefore: terms.settleBefore,
        description: terms.description,
      },
      commandId: randomUUID(),
      actAs: [providerParty],
    });
    await waitForActivePqsContracts(pqs, [renewalId, siblingId]);
    const before = (await findActiveLicenses(pqs, providerParty)).find(
      ({ license }) => license.contractId === licenseId,
    );
    if (!before) throw new Error('License missing from joined PQS query');
    // Both requests have identical terms and keys but independent settlement references.
    const pending = before.renewals.map(({ renewal, allocationCid }) => [
      renewal.contractId,
      allocationCid,
    ]);
    expect(pending).toHaveLength(2);
    expect(pending).toEqual(
      expect.arrayContaining([
        [renewalId, undefined],
        [siblingId, undefined],
      ]),
    );

    await tokenApi(
      walletUrl,
      '/api/validator/v0/wallet/tap',
      { amount: '1000', command_id: randomUUID() },
      token,
    );
    const request = await findActiveById(pqs, AllocationRequest, renewalId);
    if (!request) throw new Error('Active V2 renewal allocation request missing from PQS');
    expect(request.contractId.toString()).toBe(String(renewalId));
    const { settlement, allocations } = request.payload;
    const allocationSpecification = allocations[0];
    if (!allocationSpecification) throw new Error('V2 renewal request has no allocation terms');
    const allocated = await tokenApi<{ output: { allocation_cid?: string } }>(
      walletUrl,
      '/api/validator/v2/allocations',
      toWalletAllocationV2Request(settlement, allocationSpecification),
      token,
    );
    const returnedId = allocated.output.allocation_cid;
    if (!returnedId) throw new Error('Wallet did not return a completed allocation');
    const allocationId = ContractId(Allocation).decoder.runWithException(returnedId);
    await waitForActivePqsContracts(pqs, [allocationId]);
    const allocation = await findActiveById(pqs, Allocation, allocationId);
    if (!allocation) throw new Error('Funded V2 allocation missing from PQS');
    expect(allocation.payload.settlement).toEqual(settlement);
    expect(allocation.payload.allocation).toEqual(allocationSpecification);
    for (const party of [providerParty, userParty]) {
      const joined = (await findActiveLicenses(pqs, party)).find(
        ({ license }) => license.contractId === licenseId,
      );
      expect(
        joined?.renewals.map(({ renewal, allocationCid }) => [renewal.contractId, allocationCid]),
      ).toEqual(pending.map(([id, cid]) => [id, id === renewalId ? allocationId : cid]));
    }

    const completeRenewal = async (requestContractId: string, commandId: string) =>
      app.handle(
        new Request(
          `${origin}/licenses/${encodeURIComponent(licenseId)}:complete-renewal?commandId=${commandId}`,
          {
            method: 'POST',
            headers: jsonHeaders,
            body: JSON.stringify({
              renewalRequestContractId: requestContractId,
              allocationContractId: allocationId,
            }),
          },
        ),
      );
    const mismatchedRenewal = await completeRenewal(siblingId, randomUUID());
    expect(mismatchedRenewal.status).toBe(400);

    // The provider sees the allocation, and settlement needs the user's backing holding.
    let withheldHoldingId: string | undefined;
    const registryWithoutHolding: typeof registry = {
      ...registry,
      async getSettlementFactoryContext(choice) {
        const context = await registry.getSettlementFactoryContext(choice);
        const lockedHolding = context.disclosedContracts.find(({ templateId }) =>
          templateId.endsWith(':Splice.Amulet:LockedAmulet'),
        );
        if (!lockedHolding) throw new Error('Settlement context did not disclose a locked holding');
        withheldHoldingId = lockedHolding.contractId;
        return {
          ...context,
          disclosedContracts: context.disclosedContracts.filter(
            ({ contractId }) => contractId !== lockedHolding.contractId,
          ),
        };
      },
    };
    const rejectedCommandId = randomUUID();
    const rejected = completeLicenseRenewal(pqs, provider, registryWithoutHolding, providerParty, {
      licenseId,
      renewalRequestContractId: renewalId,
      allocationContractId: allocationId,
      commandId: rejectedCommandId,
    });
    await expect(rejected).rejects.toMatchObject({
      name: 'LedgerApiError',
      commandId: rejectedCommandId,
      updateId: undefined,
      cause: { grpcCodeValue: GRPC_NOT_FOUND, code: 'CONTRACT_NOT_FOUND' },
    });
    if (!withheldHoldingId) throw new Error('The test did not withhold a holding disclosure');
    await expect(rejected).rejects.toMatchObject({
      cause: { cause: expect.stringContaining(withheldHoldingId) },
    });
    const stillActive = await Promise.all([
      findActiveById(pqs, License, licenseId),
      findActiveById(pqs, LicenseRenewalRequest, renewalId),
      findActiveById(pqs, Allocation, allocationId),
    ]);
    expect(stillActive.map((contract) => contract?.contractId)).toEqual([
      licenseId,
      renewalId,
      allocationId,
    ]);

    const completion = await completeRenewal(renewalId, randomUUID());
    expect(completion.status).toBe(200);
    const { licenseId: replacementId } = (await completion.json()) as { licenseId: string };
    expect(replacementId).not.toBe(licenseId);
    await waitForActivePqsContracts(pqs, [replacementId]);
    const replacement = await findActiveById(pqs, License, replacementId);
    expect(replacement?.payload).toEqual({ ...original.payload, expiresAt: expect.any(String) });
    expect(Date.parse(replacement?.payload.expiresAt ?? '')).toBeGreaterThanOrEqual(
      Date.parse(original.payload.expiresAt) + 86_400_000,
    );
    expect(await findActiveById(pqs, License, licenseId)).toBeUndefined();
    expect(await findActiveById(pqs, LicenseRenewalRequest, renewalId)).toBeUndefined();
    expect(await findActiveById(pqs, AllocationRequest, renewalId)).toBeUndefined();
    expect(await findActiveById(pqs, Allocation, allocationId)).toBeUndefined();
    const repeatedCompletion = await completeRenewal(renewalId, randomUUID());
    expect(repeatedCompletion.status).toBe(404);
    expect(await repeatedCompletion.json()).toEqual({ message: 'Renewal request not found' });
    const after = await findActiveLicenses(pqs, providerParty);
    expect(after.some(({ license }) => license.contractId === licenseId)).toBe(false);
    const renewed = after.find(({ license }) => license.contractId === replacementId);
    expect(
      renewed?.renewals.map(({ renewal, allocationCid }) => [renewal.contractId, allocationCid]),
    ).toEqual(pending.filter(([id]) => id !== renewalId));

    // Exercises the expiry route with the same AppProvider credentials.
    const expiration = await app.handle(
      new Request(
        `${origin}/licenses/${encodeURIComponent(replacementId)}:expire?commandId=${randomUUID()}`,
        {
          method: 'POST',
          headers: jsonHeaders,
          body: JSON.stringify({ meta: {} }),
        },
      ),
    );
    expect(expiration.status).toBe(500);
    expect(expiration.headers.get('content-type')).toMatch(/^application\/problem\+json/);
    expect(await expiration.json()).toEqual({ message: 'Internal Server Error' });
    expect(await findActiveById(pqs, License, replacementId)).toBeDefined();
    expect(
      (await snapshot(provider, providerParty, License.templateId)).some(
        ({ contractId }) => contractId === replacementId,
      ),
    ).toBe(true);
  } finally {
    await pqs.end();
  }
}

test.each(['shared-secret', 'oauth2'] as const)(
  'Rejects a missing holding disclosure before settling a wallet renewal with %s',
  settleWalletRenewal,
  180_000,
);
