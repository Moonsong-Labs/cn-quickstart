// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { expect, test } from 'vitest';
import { readServiceUrl } from '../src/config/service-url.ts';
import { createScanClient } from '../src/integrations/scan/client.ts';
import { ScanError } from '../src/integrations/scan/error.ts';

const env = { SCAN_URL: 'http://splice:5012/prefix', SCAN_ALLOW_HTTP: 'true' };

/** A fetch that answers each request with the next of `answers`, and records what was asked. */
function fakeFetch(answers: { status?: number; body: unknown }[]) {
  const requests: { url: string; body?: unknown }[] = [];
  const fetchRequest = async (url: URL, init: RequestInit) => {
    requests.push({
      url: url.href,
      ...(typeof init.body === 'string' && { body: JSON.parse(init.body) }),
    });
    const answer = answers.shift();
    if (!answer) throw new Error('unexpected request');
    return Response.json(answer.body, { status: answer.status ?? 200 });
  };
  return { requests, fetchRequest };
}

test('readServiceUrl keeps the path prefix and refuses unsafe URLs', () => {
  expect(readServiceUrl('SCAN', env).href).toBe('http://splice:5012/prefix/');
  expect(() => readServiceUrl('SCAN', {})).toThrow('SCAN_URL is required');
  expect(() => readServiceUrl('SCAN', { SCAN_URL: 'http://splice:5012' })).toThrow(
    'SCAN_ALLOW_HTTP=true',
  );
  expect(() => readServiceUrl('SCAN', { SCAN_URL: 'https://user:pw@scan' })).toThrow('credentials');
});

test('isFeatured reads the featured app right of the party', async () => {
  const { requests, fetchRequest } = fakeFetch([
    { body: { featured_app_right: { contract_id: 'right' } } },
    { body: {} },
  ]);
  const scan = createScanClient(env, fetchRequest);

  expect(await scan.isFeatured('provider::ns')).toBe(true);
  expect(await scan.isFeatured('provider::ns')).toBe(false);
  expect(requests[0].url).toBe(
    'http://splice:5012/prefix/api/scan/v0/featured-apps/provider%3A%3Ans',
  );
});

test('getRewardConfig reads the tick and the minting version', async () => {
  /** A DSO answer with the given reward configuration. */
  const dso = (rewardConfig?: unknown) => ({
    body: {
      amulet_rules: {
        contract: {
          payload: {
            configSchedule: {
              initialValue: {
                tickDuration: { microseconds: '60000000' },
                ...(rewardConfig !== undefined && { rewardConfig }),
              },
              futureValues: [
                {
                  _1: '2026-12-14T12:00:00Z',
                  _2: { tickDuration: { microseconds: '120000000' } },
                },
              ],
            },
          },
        },
      },
    },
  });
  const { fetchRequest } = fakeFetch([
    dso({ mintingVersion: 'RewardVersion_TrafficBasedAppRewards' }),
    dso(),
  ]);
  const scan = createScanClient(env, fetchRequest);

  /** Before the scheduled change starts. */
  const before = new Date('2026-12-14T11:00:00Z');
  expect(await scan.getRewardConfig(before)).toEqual({ roundSeconds: 60, trafficBased: true });
  expect(await scan.getRewardConfig(new Date('2026-12-14T13:00:00Z'))).toEqual({
    roundSeconds: 120,
    trafficBased: false,
  });
});

test('listEventsSince pages from the last event until a short page, keeping the window', async () => {
  /** An event with a verdict, recorded at `time` in `migration`. */
  const event = (time: string, migration = 0) => ({
    verdict: {
      update_id: time,
      migration_id: migration,
      record_time: time,
      submitting_parties: [],
    },
  });
  /** A full page that ends with a reassignment, which has no verdict, in migration 1. */
  const full = [
    ...Array.from({ length: 499 }, (_, index) =>
      event(`2026-12-14T16:00:${String(index % 60).padStart(2, '0')}Z`),
    ),
    {
      update: { record_time: '2026-12-14T16:01:00Z', event: { migration_id: 1 } },
      verdict: null,
    },
  ];
  const { requests, fetchRequest } = fakeFetch([
    { body: { events: full } },
    // The older event of migration 1 comes after migration 0 in Scan's order, but before the window.
    { body: { events: [event('2026-12-14T15:00:00Z', 1), event('2026-12-14T16:05:00Z', 1)] } },
  ]);
  const scan = createScanClient(env, fetchRequest);

  const events = await scan.listEventsSince(new Date('2026-12-14T15:30:00Z'));

  expect(events).toHaveLength(501);
  expect(requests.map((request) => request.body)).toEqual([
    {
      page_size: 500,
      after: { after_migration_id: 0, after_record_time: '2026-12-14T15:30:00.000Z' },
    },
    {
      page_size: 500,
      after: { after_migration_id: 1, after_record_time: '2026-12-14T16:01:00Z' },
    },
  ]);
});

test('a failed request is a ScanError without the response body', async () => {
  const { fetchRequest } = fakeFetch([{ status: 503, body: { secret: 'detail' } }]);
  const scan = createScanClient(env, fetchRequest);

  const error = await scan.isFeatured('p').catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(ScanError);
  expect((error as Error).message).toBe('Scan v0/featured-apps/p returned HTTP 503');
});
