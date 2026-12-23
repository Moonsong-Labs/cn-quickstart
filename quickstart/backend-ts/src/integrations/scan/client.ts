// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import {
  array,
  boolean,
  constant,
  type Decoder,
  dict,
  number,
  object,
  oneOf,
  optional,
  string,
  succeed,
  unknownJson,
} from '@mojotech/json-type-validation';
import { readServiceUrl } from '../../config/service-url.ts';
import { ScanError } from './error.ts';

/** The most events Scan returns in one page. */
const PAGE_SIZE = 500;

/**
 * The most pre-window pages that may jump a migration's cursor to `since`. Each hop covers one
 * migration whose history starts before the window. One more is a `ScanError`, so a faulty Scan cannot
 * keep the client paging.
 */
const MAX_MIGRATION_HOPS = 32;

/** Scan's page cursor: a migration ID, and a record time that applies only inside that migration. */
type EventCursor = { after_migration_id: number; after_record_time: string };

/**
 * Microseconds since the Unix epoch, or `undefined` when `value` is not a time.
 * Scan writes record times with microsecond resolution. `Date.parse` keeps milliseconds only.
 */
function epochMicros(value: string): bigint | undefined {
  const millis = Date.parse(value);
  if (Number.isNaN(millis)) return undefined;
  const fraction = /\.(\d+)/.exec(value)?.[1] ?? '';
  /** Digits past the millisecond, which `Date.parse` already counted. */
  const extraMicros = Number(`${fraction}000000`.slice(0, 6)) % 1_000;
  return BigInt(millis) * 1_000n + BigInt(extraMicros);
}

/**
 * True when `next` is strictly later than `current` in Scan's `(migration_id, record_time)` order.
 * Record times are compared as instants, so `...00Z` and `...00.000Z` count as the same time, and
 * two times in the same millisecond still advance when their microseconds differ.
 */
function cursorAdvances(current: EventCursor, next: EventCursor): boolean {
  if (next.after_migration_id !== current.after_migration_id) {
    return next.after_migration_id > current.after_migration_id;
  }
  const nextTime = epochMicros(next.after_record_time);
  const currentTime = epochMicros(current.after_record_time);
  return nextTime !== undefined && currentTime !== undefined && nextTime > currentTime;
}

/** Accepts a JSON integer, or an integer written as a string, as Scan writes some numbers. */
const integer: Decoder<number> = oneOf(
  number(),
  string().map((value) => Number(value)),
).where((value) => Number.isSafeInteger(value), 'Expected an integer');

/** Accepts a value, `null` or a missing field, and turns `null` into `undefined`. Scan writes `null` for absent parts. */
function maybe<T>(decoder: Decoder<T>): Decoder<T | undefined> {
  return optional(oneOf<T | null>(decoder, constant(null))).map((value) => value ?? undefined);
}

/** One party's share of a transaction's traffic, in bytes. */
const activityRecord = object({ party: string(), weight: integer });

/** Where an event sits in Scan's order: by migration, then by record time. */
const position = { migration_id: integer, record_time: string() };

/**
 * Where an update sits. A transaction has its migration ID at the top. A reassignment has it inside `event`,
 * and is read as if it were at the top.
 */
const updatePosition: Decoder<{ migration_id: number; record_time: string }> = oneOf(
  object(position),
  object({ record_time: string(), event: object({ migration_id: integer }) }).map(
    ({ record_time, event }) => ({ migration_id: event.migration_id, record_time }),
  ),
);

/**
 * A Scan event: the update, the mediator's verdict on a transaction, and the traffic it counted for featured
 * apps. Only the update's position is read. Either the update or the verdict can be absent.
 */
const scanEvent = object({
  update: maybe(updatePosition),
  verdict: maybe(
    object({
      ...position,
      update_id: string(),
      submitting_parties: array(string()),
      transaction_views: maybe(
        object({
          views: array(
            object({
              informees: array(string()),
              confirming_parties: array(object({ parties: array(string()) })),
            }),
          ),
        }),
      ),
    }),
  ),
  traffic_summary: maybe(object({ total_traffic_cost: integer })),
  app_activity_records: maybe(object({ round_number: integer, records: array(activityRecord) })),
});

/** A Scan event as the rewards module reads it. */
export type ScanEvent = ReturnType<typeof scanEvent.runWithException>;

/** A round contract inside Scan's open-and-issuing response. Only the round number is read. */
const roundContract = object({
  contract: object({ payload: object({ round: object({ number: integer }) }) }),
});

/**
 * The parts of an Amulet configuration that the rewards page needs: the round length and whether rewards are
 * paid by traffic. A network without a reward configuration has no `mintingVersion`.
 */
const amuletConfig = object({
  tickDuration: object({ microseconds: integer }),
  rewardConfig: maybe(
    oneOf<{ mintingVersion?: string }>(object({ mintingVersion: string() }), succeed({})),
  ),
});

/** The DSO's `AmuletRules` configuration schedule: the first value, and later ones from the time they start. */
const amuletRules = object({
  amulet_rules: object({
    contract: object({
      payload: object({
        configSchedule: object({
          initialValue: amuletConfig,
          futureValues: maybe(array(object({ _1: string(), _2: amuletConfig }))),
        }),
      }),
    }),
  }),
});

/**
 * Creates the unauthenticated Scan client that the rewards page reads from.
 * Every failure is a `ScanError`, with any upstream detail kept in its cause.
 */
export function createScanClient(
  env: NodeJS.ProcessEnv = process.env,
  fetchRequest: (url: URL, init: RequestInit) => Promise<Response> = fetch,
) {
  /** The validated `SCAN_URL`, ending in a slash so that paths resolve below it. */
  const baseUrl = readServiceUrl('SCAN', env);

  /** Sends one request to `api/scan/<path>` and decodes the JSON answer. Any status but 200 is an error. */
  async function request<T>(path: string, decoder: Decoder<T>, body?: unknown): Promise<T> {
    const headers = new Headers({ Accept: 'application/json' });
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    const response = await fetchRequest(new URL(`api/scan/${path}`, baseUrl), {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    }).catch((cause: unknown) => {
      throw new ScanError(`Scan ${path} request failed`, { cause });
    });
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      throw new ScanError(`Scan ${path} returned HTTP ${response.status}`);
    }
    try {
      return decoder.runWithException(await response.json());
    } catch (cause) {
      throw new ScanError(`Invalid Scan response from ${path}`, { cause });
    }
  }

  return {
    /** True when `party` holds a featured app right. */
    async isFeatured(party: string): Promise<boolean> {
      const { featured_app_right } = await request(
        `v0/featured-apps/${encodeURIComponent(party)}`,
        object({ featured_app_right: optional(unknownJson()) }),
      );
      return featured_app_right !== undefined && featured_app_right !== null;
    },

    /**
     * The round length in seconds, and whether the network pays app rewards by traffic, from the configuration
     * in effect at `now`: the latest scheduled value that has started, or the initial value when none has.
     */
    async getRewardConfig(
      now: Date = new Date(),
    ): Promise<{ roundSeconds: number; trafficBased: boolean }> {
      const rules = await request('v1/dso', amuletRules);
      /** The initial configuration and the scheduled ones, in the order they start. */
      const schedule = rules.amulet_rules.contract.payload.configSchedule;
      /** The configuration in effect. Scheduled values are listed in the order they start. */
      const config =
        (schedule.futureValues ?? [])
          .filter((entry) => Date.parse(entry._1) <= now.getTime())
          .at(-1)?._2 ?? schedule.initialValue;
      return {
        roundSeconds: Math.round(config.tickDuration.microseconds / 1_000_000),
        trafficBased:
          config.rewardConfig?.mintingVersion === 'RewardVersion_TrafficBasedAppRewards',
      };
    },

    /** The numbers of the rounds that are open, so they still count traffic. */
    async getOpenRounds(): Promise<Set<number>> {
      const { open_mining_rounds } = await request(
        'v0/open-and-issuing-mining-rounds',
        object({ open_mining_rounds: dict(roundContract) }),
        { cached_open_mining_round_contract_ids: [], cached_issuing_round_contract_ids: [] },
      );
      return new Set(
        Object.values(open_mining_rounds).map((round) => round.contract.payload.round.number),
      );
    },

    /**
     * Every event recorded after `since`, oldest first. Starts at migration 0, because every later migration
     * comes after it. Scan applies `after_record_time` only inside `after_migration_id`, so a later migration
     * can return events recorded before `since`. Those pages jump that migration's cursor to `since` and do
     * not count toward `maxPages`. In-window pages continue from the last event. Reads at most `maxPages`
     * in-window pages, so a busy network returns the oldest events of the window and leaves out the rest.
     * Rejects with a `ScanError` when a full page does not advance the cursor, or when more than
     * `MAX_MIGRATION_HOPS` full pages come from before the window, because the events read so far would be
     * incomplete or repeated.
     */
    async listEventsSince(since: Date, maxPages = 10): Promise<ScanEvent[]> {
      const events: ScanEvent[] = [];
      /** Where the next page starts. Scan pages by migration ID and record time. */
      let after: EventCursor = { after_migration_id: 0, after_record_time: since.toISOString() };
      /** In-window pages read so far. Pre-window migration hops use `hops` instead. */
      let pages = 0;
      /** Pre-window pages that jumped a migration's cursor to `since`. */
      let hops = 0;
      while (pages < maxPages) {
        const result = await request(
          'v0/events',
          object({
            events: array(scanEvent),
            /** Accepts the flag Scan may send and ignores it. */
            has_more: optional(boolean()),
          }),
          { page_size: PAGE_SIZE, after },
        );
        events.push(
          ...result.events.filter((event) => {
            /** The event's record time. An event without a position is kept. */
            const time = (event.verdict ?? event.update)?.record_time;
            return time === undefined || Date.parse(time) > since.getTime();
          }),
        );
        /** The position of the page's last event, from its verdict or, without one, its update. */
        const last = result.events.findLast((event) => event.verdict ?? event.update);
        /** The verdict's position, or the update's when the event has no verdict. */
        const lastPosition = last?.verdict ?? last?.update;
        if (result.events.length < PAGE_SIZE || !lastPosition) break;
        /** True when this full page is still in a migration's history before `since`. */
        const skipping = Date.parse(lastPosition.record_time) < since.getTime();
        const next: EventCursor = {
          after_migration_id: lastPosition.migration_id,
          after_record_time: skipping ? since.toISOString() : lastPosition.record_time,
        };
        if (!cursorAdvances(after, next)) {
          throw new ScanError('Scan v0/events returned a page that does not advance');
        }
        if (skipping) {
          if (hops === MAX_MIGRATION_HOPS) {
            throw new ScanError(
              `Scan v0/events returned more than ${MAX_MIGRATION_HOPS} pages from before the window`,
            );
          }
          hops += 1;
        } else {
          pages += 1;
        }
        after = next;
      }
      return events;
    },
  };
}

/** The Scan client the rewards module uses. */
export type ScanClient = ReturnType<typeof createScanClient>;
