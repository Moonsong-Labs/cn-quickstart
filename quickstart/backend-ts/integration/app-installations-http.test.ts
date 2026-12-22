import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { expect, test } from 'vitest';
import { createApp } from '../src/app.ts';
import { readApplicationConfig } from '../src/config/application.ts';
import { readPostgresConfig } from '../src/config/postgres.ts';
import { AppInstall, AppInstallRequest, License } from '../src/daml/licensing.ts';
import { connectLedger } from '../src/integrations/ledger/connect.ts';
import { login } from '../test/fixtures/login.ts';
import { startServer, type TestServer } from '../test/fixtures/server.ts';
import { activeContracts, connectAppUser, createAppInstallRequest } from './fixtures/ledger.ts';
import { countActive, waitForActive, waitForPqs } from './fixtures/pqs.ts';

test('Covers the installation lifecycle through HTTP against LocalNet', async () => {
  /** Uses shared-secret HTTP sessions for both parties while ledger access keeps LocalNet OAuth. */
  const application = readApplicationConfig({ ...process.env, AUTH_MODE: 'shared-secret' });
  /** The provider service identity exercises the choices exercised by the HTTP handlers. */
  const ledger = await connectLedger();
  const { user, userParty } = await connectAppUser();
  /** Identifies the configured App Provider used by the HTTP backend and assertions. */
  const providerParty = application.appProvider.partyId;
  /** Shares the live PQS database between the app and independent index checks. */
  const pqs = new Pool(readPostgresConfig());
  /** Runs the real routes on an ephemeral loopback port inside the test container. */
  const app = createApp({ ledger, application, pqs }, { port: 0, apiDocsEnabled: false });
  let server: TestServer | undefined;
  try {
    server = await startServer({ fetch: (request) => app.fetch(request) });
    /** All HTTP calls hit the real listener rather than bypassing its server adapter. */
    const origin = server.url;

    /** Sends JSON to the installation API as an authenticated party. */
    function post(path: string, cookie: string, body: object) {
      return fetch(new URL(path, origin), {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    }

    /** Reads the requested installation list with the supplied session. */
    async function list(path: '/app-install-requests' | '/app-installs', cookie: string) {
      /** Lets the same checks cover both provider and user visibility. */
      const response = await fetch(new URL(path, origin), { headers: { cookie } });
      expect(response.status).toBe(200);
      return (await response.json()) as { contractId: string }[];
    }

    /** Issues a distinct command ID for each installation action. */
    function action(path: string, contractId: string, name: string, cookie: string, body: object) {
      return post(
        `${path}/${encodeURIComponent(contractId)}:${name}?commandId=${randomUUID()}`,
        cookie,
        body,
      );
    }

    /** Creates a uniquely tagged request and waits until the backend can read it. */
    async function createRequest(timeoutMs?: number) {
      /** Distinguishes this request from onboarding and other integration fixtures. */
      const metadata = { integrationTest: randomUUID() };
      const contractId = await createAppInstallRequest(user, {
        provider: providerParty,
        user: userParty,
        meta: { values: metadata },
      });
      await waitForActive(pqs, [contractId], timeoutMs);
      return { contractId, provider: providerParty, user: userParty, meta: { data: metadata } };
    }

    /** Verifies the ledger archive and waits for the same archive to reach PQS. */
    async function expectArchived(templateId: string, id: string) {
      /** Reads the active contracts from the participant before checking indexed state. */
      const contracts = await activeContracts(ledger, providerParty, templateId);
      expect(contracts.some(({ contractId }) => contractId === id)).toBe(false);
      await waitForPqs(`the archive of ${id}`, async () => (await countActive(pqs, [id])) === 0);
    }

    /** Starts independent HTTP sessions for the provisioned parties. */
    const providerCookie = await login(app, 'app-provider');
    expect(
      (
        await post('/admin/tenant-registrations', providerCookie, {
          tenantId: 'AppUser',
          partyId: userParty,
          users: ['app-user'],
        })
      ).status,
    ).toBe(201);
    /** Uses a non-admin session for the customer visibility and cancellation checks. */
    const userCookie = await login(app, 'app-user');

    /** Verifies that rejection consumes the request without creating an installation. */
    // The first fixture may arrive while PQS is migrating or still indexing onboarding.
    const rejected = await createRequest(120_000);
    expect(await list('/app-install-requests', providerCookie)).toContainEqual(rejected);
    /** Confirms rejection returns no HTTP body. */
    const rejection = await action(
      '/app-install-requests',
      rejected.contractId,
      'reject',
      providerCookie,
      {
        meta: { data: { reason: 'integration rejection' } },
      },
    );
    expect(rejection.status).toBe(204);
    expect(await rejection.text()).toBe('');
    await expectArchived(AppInstallRequest.templateId, rejected.contractId);
    /** Filters by the request tag so unrelated installations do not affect this assertion. */
    const installsAfterRejection = await activeContracts(
      ledger,
      providerParty,
      AppInstall.templateId,
    );
    expect(
      installsAfterRejection.some(
        ({ createArgument }) =>
          AppInstall.decoder.runWithException(createArgument).meta.values.integrationTest ===
          rejected.meta.data.integrationTest,
      ),
    ).toBe(false);
    expect(
      (await list('/app-install-requests', providerCookie)).map(({ contractId }) => contractId),
    ).not.toContain(rejected.contractId);

    /** Verifies acceptance from the provider session and visibility for both signatories. */
    const accepted = await createRequest();
    expect(await list('/app-install-requests', providerCookie)).toContainEqual(accepted);
    expect(await list('/app-install-requests', userCookie)).toContainEqual(accepted);
    /** Supplies distinct metadata for the installation and the accept choice. */
    const acceptanceBody = {
      installMeta: accepted.meta,
      meta: { data: { audit: 'integration acceptance' } },
    };
    expect(
      (
        await action(
          '/app-install-requests',
          accepted.contractId,
          'accept',
          userCookie,
          acceptanceBody,
        )
      ).status,
    ).toBe(403);
    /** Uses the returned ID to check the created installation against both stores. */
    const acceptance = await action(
      '/app-install-requests',
      accepted.contractId,
      'accept',
      providerCookie,
      acceptanceBody,
    );
    expect(acceptance.status).toBe(201);
    /** Checks the accepted installation's API representation. */
    const installation = (await acceptance.json()) as { contractId: string };
    const expectedInstallation = {
      contractId: expect.any(String),
      provider: providerParty,
      user: userParty,
      meta: accepted.meta,
      numLicensesCreated: 0,
      licenseNum: null,
    };
    expect(installation).toEqual(expectedInstallation);
    /** Matches the response against the installation created by the ledger. */
    const created = (await activeContracts(ledger, providerParty, AppInstall.templateId)).find(
      ({ contractId }) => contractId === installation.contractId,
    );
    expect(AppInstall.decoder.runWithException(created?.createArgument)).toEqual({
      provider: providerParty,
      user: userParty,
      meta: { values: accepted.meta.data },
      numLicensesCreated: '0',
    });
    await expectArchived(AppInstallRequest.templateId, accepted.contractId);
    await waitForActive(pqs, [installation.contractId]);
    expect(await list('/app-installs', providerCookie)).toContainEqual(installation);
    expect(await list('/app-installs', userCookie)).toContainEqual(installation);

    const licenseMeta = { integrationTest: accepted.meta.data.integrationTest };
    const issuance = await action(
      '/app-installs',
      installation.contractId,
      'create-license',
      providerCookie,
      {
        params: { meta: { data: licenseMeta } },
      },
    );
    expect(issuance.status).toBe(201);
    const issued = (await issuance.json()) as { installId: string; licenseId: string };
    expect(issued).toEqual({ installId: installation.contractId, licenseId: expect.any(String) });

    const license = (await activeContracts(ledger, providerParty, License.templateId)).find(
      ({ contractId }) => contractId === issued.licenseId,
    );
    expect(License.decoder.runWithException(license?.createArgument)).toMatchObject({
      provider: providerParty,
      user: userParty,
      params: { meta: { values: licenseMeta } },
      licenseNum: '1',
      uuid: expect.any(String),
    });
    const successor = (await activeContracts(ledger, providerParty, AppInstall.templateId)).find(
      ({ createArgument }) =>
        AppInstall.decoder.runWithException(createArgument).meta.values.integrationTest ===
        accepted.meta.data.integrationTest,
    );
    if (!successor) throw new Error('Issuance did not produce a successor installation');
    expect(successor.contractId).not.toBe(installation.contractId);
    await expectArchived(AppInstall.templateId, installation.contractId);
    await waitForActive(pqs, [issued.licenseId, successor.contractId]);
    const expectedSuccessor = {
      ...expectedInstallation,
      contractId: successor.contractId,
      numLicensesCreated: 1,
    };
    expect(await list('/app-installs', providerCookie)).toContainEqual(expectedSuccessor);

    /** Expires the issued license from the customer's session through the HTTP route. */
    const expiration = await action('/licenses', issued.licenseId, 'expire', userCookie, {
      meta: { data: { reason: 'integration expiration' } },
    });
    expect(expiration.status).toBe(200);
    expect(expiration.headers.get('content-type')).toMatch(/^text\/plain/);
    expect(await expiration.text()).toBe('License expired successfully');
    await expectArchived(License.templateId, issued.licenseId);

    /** Cancels from the non-admin customer's HTTP session. */
    const cancellation = await action('/app-installs', successor.contractId, 'cancel', userCookie, {
      meta: { data: { reason: 'integration cancellation' } },
    });
    expect(cancellation.status).toBe(204);
    expect(await cancellation.text()).toBe('');
    await expectArchived(AppInstall.templateId, successor.contractId);
    for (const session of [providerCookie, userCookie]) {
      expect(
        (await list('/app-installs', session)).map(({ contractId }) => contractId),
      ).not.toContain(successor.contractId);
    }
  } finally {
    try {
      await server?.stop();
    } finally {
      await pqs.end();
    }
  }
}, 300_000);
