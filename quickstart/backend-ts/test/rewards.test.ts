// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { describe, expect, test, vi } from 'vitest';
import { createApp } from '../src/app.ts';
import { readApplicationConfig } from '../src/config/application.ts';
import { rewardRoutes } from '../src/http/routes/rewards.ts';
import type { ScanClient, ScanEvent } from '../src/integrations/scan/client.ts';
import { ScanError } from '../src/integrations/scan/error.ts';
import {
  buildRewards,
  loadRewards,
  nameLicensingStep,
  providerRole,
  type RewardInputs,
  sumDecimals,
} from '../src/modules/rewards/index.ts';
import { summarizeEvents } from '../src/modules/rewards/ledger.ts';
import { appDependencies } from './fixtures/dependencies.ts';

const provider = 'provider::ns';
const user = 'user::ns';

/** A Scan event for one transaction. `weight` is the traffic counted for the provider, when any. */
function event(options: {
  updateId: string;
  submitters: string[];
  confirmers?: string[];
  informees?: string[];
  weight?: number;
  round?: number;
  total?: number;
  time?: string;
}): ScanEvent {
  return {
    update: undefined,
    verdict: {
      migration_id: 0,
      update_id: options.updateId,
      record_time: options.time ?? '2026-12-14T16:00:00Z',
      submitting_parties: options.submitters,
      transaction_views: {
        views: [
          {
            informees: options.informees ?? [provider, user],
            confirming_parties: [{ parties: options.confirmers ?? options.submitters }],
          },
        ],
      },
    },
    traffic_summary: { total_traffic_cost: options.total ?? 1000 },
    app_activity_records:
      options.weight === undefined
        ? undefined
        : {
            round_number: options.round ?? 10,
            records: [{ party: provider, weight: options.weight }],
          },
  };
}

/** Inputs with no activity, which each test extends. */
const base: RewardInputs = {
  provider,
  featured: true,
  trafficBased: true,
  roundSeconds: 60,
  openRounds: new Set(),
  events: [],
  steps: new Map(),
  coupons: [],
  now: new Date('2026-12-14T16:30:00Z'),
};

describe('nameLicensingStep', () => {
  test('names the first licensing exercise', () => {
    expect(
      nameLicensingStep([
        { template: 'Licensing.AppInstall:AppInstallRequest', choice: 'AppInstallRequest_Accept' },
        { template: 'Licensing.AppInstall:AppInstall' },
      ]),
    ).toBe('Accept install request');
  });

  test('names a lone install request as the App User request', () => {
    expect(nameLicensingStep([{ template: 'Licensing.AppInstall:AppInstallRequest' }])).toBe(
      'Request app install',
    );
  });

  test('names a renewal withdrawn through the allocation request interface', () => {
    expect(
      nameLicensingStep([
        {
          template: 'Splice.Api.Token.AllocationRequestV2:AllocationRequest',
          choice: 'AllocationRequest_Withdraw',
        },
        { template: 'Splice.Api.Token.AllocationRequestV2:AllocationRequest', choice: 'Archive' },
      ]),
    ).toBe('Withdraw license renewal');
  });

  test('does not name a plain archive of an install request', () => {
    expect(
      nameLicensingStep([
        { template: 'Licensing.AppInstall:AppInstallRequest', choice: 'Archive' },
      ]),
    ).toBeNull();
  });

  test('returns null for a transaction outside the licensing flow', () => {
    expect(
      nameLicensingStep([
        { template: 'Splice.Amulet:AmuletRules', choice: 'AmuletRules_Transfer' },
      ]),
    ).toBeNull();
  });
});

describe('providerRole', () => {
  test('tells submitted, confirmed and observed apart', () => {
    const verdict = (submitters: string[], confirmers: string[]) =>
      event({ updateId: 'u', submitters, confirmers }).verdict as NonNullable<ScanEvent['verdict']>;
    expect(providerRole(verdict([provider], [provider]), provider)).toBe('submitted');
    expect(providerRole(verdict([user], [user, provider]), provider)).toBe('confirmed');
    expect(providerRole(verdict([user], [user]), provider)).toBe('observed');
  });
});

test('sumDecimals adds amounts without losing digits', () => {
  expect(sumDecimals(['1.5', '2'])).toBe('3.5000000000');
  expect(sumDecimals(['0.0000000001', '123456789012345678.9999999999'])).toBe(
    '123456789012345679.0000000000',
  );
  expect(sumDecimals([])).toBe('0.0000000000');
});

test('summarizeEvents keeps creations and exercises in node order, naming interface exercises by interface', () => {
  expect(
    summarizeEvents([
      {
        CreatedEvent: { nodeId: 2, templateId: 'pkg:Licensing.AppInstall:AppInstall' },
      },
      {
        ExercisedEvent: {
          nodeId: 1,
          templateId: 'pkg:Licensing.AppInstall:AppInstallRequest',
          choice: 'AppInstallRequest_Accept',
        },
      },
      { ArchivedEvent: { nodeId: 3, templateId: 'pkg:Licensing.AppInstall:AppInstallRequest' } },
      {
        ExercisedEvent: {
          nodeId: 4,
          templateId: 'pkg:Splice.ExternalPartyAmuletRules:ExternalPartyAmuletRules',
          interfaceId: 'pkg:Splice.Api.Token.AllocationInstructionV2:AllocationFactory',
          choice: 'AllocationFactory_Allocate',
        },
      },
    ] as never),
  ).toEqual([
    { template: 'Licensing.AppInstall:AppInstallRequest', choice: 'AppInstallRequest_Accept' },
    { template: 'Licensing.AppInstall:AppInstall' },
    {
      template: 'Splice.Api.Token.AllocationInstructionV2:AllocationFactory',
      choice: 'AllocationFactory_Allocate',
    },
  ]);
});

describe('buildRewards', () => {
  test('lists licensing steps newest first, with the provider role and traffic', () => {
    const rewards = buildRewards({
      ...base,
      events: [
        event({ updateId: 'request', submitters: [user], time: '2026-12-14T16:00:00Z' }),
        event({
          updateId: 'accept',
          submitters: [provider],
          weight: 400,
          total: 400,
          time: '2026-12-14T16:01:00Z',
        }),
        event({ updateId: 'background', submitters: [provider], weight: 300 }),
      ],
      steps: new Map([
        ['request', 'Request app install'],
        ['accept', 'Accept install request'],
        ['background', null],
      ]),
    });
    expect(rewards.activity).toEqual([
      {
        updateId: 'accept',
        recordTime: '2026-12-14T16:01:00Z',
        action: 'Accept install request',
        submitter: 'App Provider',
        role: 'submitted',
        providerBytes: 400,
        totalBytes: 400,
        round: 10,
      },
      {
        updateId: 'request',
        recordTime: '2026-12-14T16:00:00Z',
        action: 'Request app install',
        submitter: 'App User',
        role: 'observed',
        providerBytes: 0,
        totalBytes: 1000,
      },
    ]);
    expect(rewards.rounds).toEqual([
      { round: 10, status: 'closed', providerBytes: 700, licensingBytes: 400 },
    ]);
  });

  test('gives each round its stage and adds up the minted coupons', () => {
    const rewards = buildRewards({
      ...base,
      openRounds: new Set([14]),
      events: [9, 10, 11, 12, 13, 14].map((round) =>
        event({ updateId: `u${round}`, submitters: [provider], weight: 100, round }),
      ),
      coupons: [
        {
          round: 10,
          amount: '1.25',
          expiresAt: '2026-12-15T00:00:00Z',
          archivedAt: '2026-12-14T16:00:00Z',
        },
        {
          round: 11,
          amount: '2',
          expiresAt: '2026-12-14T00:00:00Z',
          archivedAt: '2026-12-14T01:00:00Z',
        },
        { round: 12, amount: '3', expiresAt: '2026-12-15T00:00:00Z' },
        { round: 9, amount: '4', expiresAt: '2026-12-14T16:00:00Z' },
      ],
    });
    expect(
      rewards.rounds.map(({ round, status, amountCc }) => ({ round, status, amountCc })),
    ).toEqual([
      { round: 14, status: 'open', amountCc: undefined },
      { round: 13, status: 'closed', amountCc: undefined },
      { round: 12, status: 'coupon', amountCc: '3' },
      { round: 11, status: 'expired', amountCc: '2' },
      { round: 10, status: 'minted', amountCc: '1.25' },
      { round: 9, status: 'expired', amountCc: '4' },
    ]);
    expect(rewards.mintedCc).toBe('1.2500000000');
  });
});

test('loadRewards reads each update once and keeps the name', async () => {
  /** Update IDs the ledger was asked for, in order. */
  const reads: string[] = [];
  const scan = {
    isFeatured: async () => true,
    getRewardConfig: async () => ({ roundSeconds: 60, trafficBased: true }),
    getOpenRounds: async () => new Set<number>(),
    listEventsSince: async () => [
      event({ updateId: 'accept', submitters: [provider], weight: 10 }),
      event({ updateId: 'elsewhere', submitters: [user], informees: [user] }),
    ],
  } as unknown as ScanClient;
  const sources = {
    scan,
    readUpdate: async (updateId: string) => {
      reads.push(updateId);
      return [
        { template: 'Licensing.AppInstall:AppInstallRequest', choice: 'AppInstallRequest_Accept' },
      ];
    },
    listCoupons: async () => [],
  };
  const cache = new Map<string, string | null>();

  const first = await loadRewards(sources, provider, cache);
  await loadRewards(sources, provider, cache);

  expect(first.activity.map((activity) => activity.action)).toEqual(['Accept install request']);
  expect(reads).toEqual(['accept']);
});

test('loadRewards drops names of updates that left the window', async () => {
  const scan = {
    isFeatured: async () => true,
    getRewardConfig: async () => ({ roundSeconds: 60, trafficBased: true }),
    getOpenRounds: async () => new Set<number>(),
    listEventsSince: async () => [event({ updateId: 'recent', submitters: [provider] })],
  } as unknown as ScanClient;
  /** Holds a name from a window that has passed. */
  const cache = new Map<string, string | null>([['old', 'Create license']]);

  await loadRewards(
    { scan, readUpdate: async () => [], listCoupons: async () => [] },
    provider,
    cache,
  );

  expect([...cache.keys()]).toEqual(['recent']);
});

describe('GET /rewards', () => {
  /** An app in shared-secret mode with the given rewards sources, plus a login helper. */
  function rewardsApp(rewards?: Parameters<typeof createApp>[0]['rewards']) {
    const application = readApplicationConfig({
      AUTH_MODE: 'shared-secret',
      APP_PROVIDER_PARTY: provider,
    });
    const app = createApp({ ...appDependencies, application, rewards });
    const request = (path: string, options?: RequestInit) =>
      app.handle(new Request(`http://localhost${path}`, options));
    /** Logs in as `username` and returns the session cookie. */
    async function login(username: string) {
      const response = await request('/login', {
        method: 'POST',
        body: new URLSearchParams({ username }),
      });
      return response.headers.get('set-cookie')?.split(';')[0] ?? '';
    }
    /** Registers a tenant with one user, as the App Provider. */
    async function register(username: string) {
      await request('/admin/tenant-registrations', {
        method: 'POST',
        headers: { cookie: await login('app-provider'), 'content-type': 'application/json' },
        body: JSON.stringify({ tenantId: username, partyId: user, users: [username] }),
      });
    }
    return { request, login, register };
  }

  /** Sources with no activity. */
  const quiet = {
    scan: {
      isFeatured: async () => true,
      getRewardConfig: async () => ({ roundSeconds: 60, trafficBased: true }),
      getOpenRounds: async () => new Set<number>(),
      listEventsSince: async () => [],
    } as unknown as ScanClient,
    readUpdate: async () => null,
    listCoupons: async () => [],
  };

  test('answers the App Provider, and refuses everyone else', async () => {
    const { request, login, register } = rewardsApp(quiet);
    await register('customer');

    expect((await request('/rewards')).status).toBe(401);
    const customer = await request('/rewards', { headers: { cookie: await login('customer') } });
    expect(customer.status).toBe(403);
    const admin = await request('/rewards', { headers: { cookie: await login('app-provider') } });
    expect(admin.status).toBe(200);
    expect(await admin.json()).toMatchObject({ featured: true, activity: [], rounds: [] });
  });

  test('answers 503 without Scan and 500 when Scan fails', async () => {
    const missing = rewardsApp();
    expect(
      (
        await missing.request('/rewards', {
          headers: { cookie: await missing.login('app-provider') },
        })
      ).status,
    ).toBe(503);

    const failing = rewardsApp({
      ...quiet,
      scan: {
        ...quiet.scan,
        isFeatured: async () => {
          throw new ScanError('Scan v0/featured-apps returned HTTP 503');
        },
      } as unknown as ScanClient,
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const response = await failing.request('/rewards', {
        headers: { cookie: await failing.login('app-provider') },
      });
      expect(response.status).toBe(500);
      expect(error).toHaveBeenCalledWith('Loading rewards failed', {
        errorName: 'ScanError',
        message: 'Scan v0/featured-apps returned HTTP 503',
      });
    } finally {
      error.mockRestore();
    }
  });

  test('a failed login check answers 500 without its error text', async () => {
    const routes = rewardRoutes(provider, quiet, async () => {
      throw new Error('Keycloak discovery failed at http://keycloak.internal');
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const response = await routes.handle(new Request('http://localhost/rewards'));
      expect(response.status).toBe(500);
      expect(await response.text()).not.toContain('keycloak');
      expect(error).toHaveBeenCalledWith('Loading rewards failed', { errorName: 'Error' });
    } finally {
      error.mockRestore();
    }
  });
});
