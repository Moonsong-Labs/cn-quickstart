// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { expect, test } from 'vitest';
import { readScanUrl } from '../src/config/scan.ts';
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

test('readScanUrl keeps the path prefix and refuses unsafe URLs', () => {
  expect(readScanUrl(env).href).toBe('http://splice:5012/prefix/');
  expect(() => readScanUrl({})).toThrow('SCAN_URL is required');
  expect(() => readScanUrl({ SCAN_URL: 'http://splice:5012' })).toThrow('SCAN_ALLOW_HTTP=true');
  expect(() => readScanUrl({ SCAN_URL: 'https://user:pw@scan' })).toThrow('credentials');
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

  expect(await scan.getRewardConfig()).toEqual({ roundSeconds: 60, trafficBased: true });
  expect(await scan.getRewardConfig()).toEqual({ roundSeconds: 60, trafficBased: false });
});

test('listEventsSince pages from the last record time until a short page', async () => {
  /** An event recorded at `time`. */
  const event = (time: string) => ({
    verdict: { update_id: time, record_time: time, submitting_parties: [] },
  });
  const full = Array.from({ length: 500 }, (_, index) =>
    event(`2026-12-14T16:00:${String(index % 60).padStart(2, '0')}Z`),
  );
  const { requests, fetchRequest } = fakeFetch([
    { body: { events: full } },
    { body: { events: [event('2026-12-14T16:05:00Z')] } },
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
      after: { after_migration_id: 0, after_record_time: full[499].verdict.record_time },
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
