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
  const { requests, fetchRequest } = fakeFetch([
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
  expect(requests[0].url).toBe('http://splice:5012/prefix/api/scan/v1/dso');
});

/** An event with a verdict, recorded at `time` in `migration`. */
function event(time: string, migration = 0) {
  return {
    verdict: {
      update_id: `${migration}:${time}`,
      migration_id: migration,
      record_time: time,
      submitting_parties: [] as string[],
    },
  };
}

/** Microseconds since the Unix epoch. Scan record times keep microsecond resolution. */
function epochMicros(value: string): bigint {
  const millis = Date.parse(value);
  const fraction = /\.(\d+)/.exec(value)?.[1] ?? '';
  const extraMicros = Number(`${fraction}000000`.slice(0, 6)) % 1_000;
  return BigInt(millis) * 1_000n + BigInt(extraMicros);
}

/**
 * Answers `POST /v0/events` the way Scan pages history: events are ordered by `(migration_id,
 * record_time)`, and `after_record_time` applies only inside `after_migration_id`.
 */
function scanHistory(history: ReturnType<typeof event>[]) {
  const requests: { url: string; body?: unknown }[] = [];
  const ordered = [...history].sort((left, right) => {
    if (left.verdict.migration_id !== right.verdict.migration_id) {
      return left.verdict.migration_id - right.verdict.migration_id;
    }
    const delta = epochMicros(left.verdict.record_time) - epochMicros(right.verdict.record_time);
    return delta < 0n ? -1 : delta > 0n ? 1 : 0;
  });
  const fetchRequest = async (url: URL, init: RequestInit) => {
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    requests.push({
      url: url.href,
      ...(body !== undefined && { body }),
    });
    const after = body.after as { after_migration_id: number; after_record_time: string };
    const pageSize = body.page_size as number;
    const events = ordered
      .filter((item) => {
        if (item.verdict.migration_id !== after.after_migration_id) {
          return item.verdict.migration_id > after.after_migration_id;
        }
        return epochMicros(item.verdict.record_time) > epochMicros(after.after_record_time);
      })
      .slice(0, pageSize);
    return Response.json({ events });
  };
  return { requests, fetchRequest };
}

/** `count` events in `migration`, one second apart, starting at `start`. */
function eventsFrom(start: string, count: number, migration: number) {
  const startMs = Date.parse(start);
  return Array.from({ length: count }, (_, index) =>
    event(new Date(startMs + index * 1_000).toISOString(), migration),
  );
}

test('listEventsSince pages from the last event until a short page, keeping the window', async () => {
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

test('listEventsSince jumps to since across migrations without spending the in-window page budget', async () => {
  const since = new Date('2026-12-14T16:00:00Z');
  /** More than `PAGE_SIZE * maxPages` events before `since`, split across two later migrations. */
  const history = [
    ...eventsFrom('2026-12-01T00:00:00Z', 10, 0),
    ...eventsFrom('2026-12-02T00:00:00Z', 3_000, 1),
    ...eventsFrom('2026-12-10T00:00:00Z', 2_500, 2),
    ...eventsFrom('2026-12-14T16:00:01Z', 1_001, 2),
  ];
  const { requests, fetchRequest } = scanHistory(history);
  const scan = createScanClient(env, fetchRequest);

  const events = await scan.listEventsSince(since, 2);

  expect(events).toHaveLength(1_000);
  expect(events[0]?.verdict?.record_time).toBe('2026-12-14T16:00:01.000Z');
  expect(events.at(-1)?.verdict?.record_time).toBe('2026-12-14T16:16:40.000Z');
  expect(requests.map((request) => request.body)).toEqual([
    {
      page_size: 500,
      after: { after_migration_id: 0, after_record_time: '2026-12-14T16:00:00.000Z' },
    },
    {
      page_size: 500,
      after: { after_migration_id: 1, after_record_time: '2026-12-14T16:00:00.000Z' },
    },
    {
      page_size: 500,
      after: { after_migration_id: 2, after_record_time: '2026-12-14T16:00:00.000Z' },
    },
    {
      page_size: 500,
      after: { after_migration_id: 2, after_record_time: '2026-12-14T16:08:20.000Z' },
    },
  ]);
});

test('listEventsSince keeps paging when consecutive cursors differ only by microseconds', async () => {
  const since = new Date('2026-12-14T16:00:01.000Z');
  /**
   * Two full pages whose last record times fall in the same millisecond, then one later event.
   * A millisecond cursor compare would stop after the second page and drop that last event.
   */
  const history = Array.from({ length: 1_001 }, (_, index) =>
    event(
      index < 1_000
        ? `2026-12-14T16:00:02.${String(index).padStart(6, '0')}Z`
        : '2026-12-14T16:00:02.001000Z',
    ),
  );
  const { requests, fetchRequest } = scanHistory(history);
  const scan = createScanClient(env, fetchRequest);

  const events = await scan.listEventsSince(since);

  expect(events).toHaveLength(1_001);
  expect(events.at(-1)?.verdict?.record_time).toBe('2026-12-14T16:00:02.001000Z');
  expect(requests.map((request) => request.body)).toEqual([
    {
      page_size: 500,
      after: { after_migration_id: 0, after_record_time: '2026-12-14T16:00:01.000Z' },
    },
    {
      page_size: 500,
      after: { after_migration_id: 0, after_record_time: '2026-12-14T16:00:02.000499Z' },
    },
    {
      page_size: 500,
      after: { after_migration_id: 0, after_record_time: '2026-12-14T16:00:02.000999Z' },
    },
  ]);
});

test.each([
  { page: 'pre-window', start: '2026-12-01T00:00:00Z' },
  { page: 'in-window', start: '2026-12-14T16:00:01Z' },
])('listEventsSince rejects when Scan repeats a full $page page', async ({ start }) => {
  const repeated = eventsFrom(start, 500, 1);
  let calls = 0;
  const fetchRequest = async () => {
    calls += 1;
    if (calls > 5) throw new Error('pagination did not terminate');
    return Response.json({ events: repeated });
  };
  const scan = createScanClient(env, fetchRequest);

  const error = await scan
    .listEventsSince(new Date('2026-12-14T16:00:00Z'))
    .catch((cause: unknown) => cause);

  expect(error).toBeInstanceOf(ScanError);
  expect((error as ScanError).message).toBe('Scan v0/events returned a page that does not advance');
  expect(calls).toBe(2);
});

/** Migrations 1 to `count`, each with one full page of events from before the window. */
function oldMigrations(count: number) {
  return Array.from({ length: count }, (_, index) =>
    eventsFrom(new Date(Date.UTC(2026, 9, 1 + index)).toISOString(), 500, index + 1),
  ).flat();
}

test('listEventsSince reaches the window behind 32 old migrations', async () => {
  const recent = eventsFrom('2026-12-14T16:00:01Z', 3, 33);
  const { requests, fetchRequest } = scanHistory([...oldMigrations(32), ...recent]);
  const scan = createScanClient(env, fetchRequest);

  const events = await scan.listEventsSince(new Date('2026-12-14T16:00:00Z'));

  expect(events.map((item) => item.verdict?.update_id)).toEqual(
    recent.map((item) => item.verdict.update_id),
  );
  expect(requests).toHaveLength(33);
});

test('listEventsSince rejects when more than 32 old migrations precede the window', async () => {
  const recent = eventsFrom('2026-12-14T16:00:01Z', 3, 34);
  const { requests, fetchRequest } = scanHistory([...oldMigrations(33), ...recent]);
  const scan = createScanClient(env, fetchRequest);

  const error = await scan
    .listEventsSince(new Date('2026-12-14T16:00:00Z'))
    .catch((cause: unknown) => cause);

  expect(error).toBeInstanceOf(ScanError);
  expect((error as ScanError).message).toBe(
    'Scan v0/events returned more than 32 pages from before the window',
  );
  expect(requests).toHaveLength(33);
});

test('a failed request is a ScanError without the response body', async () => {
  const { fetchRequest } = fakeFetch([{ status: 503, body: { secret: 'detail' } }]);
  const scan = createScanClient(env, fetchRequest);

  const error = await scan.isFeatured('p').catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(ScanError);
  expect((error as Error).message).toBe('Scan v0/featured-apps/p returned HTTP 503');
});
