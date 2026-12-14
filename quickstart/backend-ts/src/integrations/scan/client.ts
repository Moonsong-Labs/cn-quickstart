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
import { readScanUrl } from '../../config/scan.ts';
import { ScanError } from './error.ts';

/** The most events Scan returns in one page. */
const PAGE_SIZE = 500;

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

/** A Scan event: the mediator's verdict on a transaction, and the traffic it counted for featured apps. */
const scanEvent = object({
  verdict: maybe(
    object({
      update_id: string(),
      record_time: string(),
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
 * The parts of the DSO's `AmuletRules` that the rewards page needs: the round length and whether rewards are
 * paid by traffic. A network without a reward configuration has no `mintingVersion`.
 */
const amuletRules = object({
  amulet_rules: object({
    contract: object({
      payload: object({
        configSchedule: object({
          initialValue: object({
            tickDuration: object({ microseconds: integer }),
            rewardConfig: maybe(
              oneOf<{ mintingVersion?: string }>(object({ mintingVersion: string() }), succeed({})),
            ),
          }),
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
  const baseUrl = readScanUrl(env);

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

    /** The round length in seconds, and whether the network pays app rewards by traffic. */
    async getRewardConfig(): Promise<{ roundSeconds: number; trafficBased: boolean }> {
      const rules = await request('v0/dso', amuletRules);
      const config = rules.amulet_rules.contract.payload.configSchedule.initialValue;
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
     * Every event recorded after `since`, oldest first. Reads at most `maxPages` pages, so a busy network
     * returns the oldest events of the window and leaves out the rest.
     */
    async listEventsSince(since: Date, maxPages = 10): Promise<ScanEvent[]> {
      const events: ScanEvent[] = [];
      /** Where the next page starts. Scan pages by migration ID and record time. */
      let after = { after_migration_id: 0, after_record_time: since.toISOString() };
      for (let page = 0; page < maxPages; page++) {
        const result = await request(
          'v0/events',
          object({
            events: array(scanEvent),
            /** Accepts the flag Scan may send and ignores it. */
            has_more: optional(boolean()),
          }),
          { page_size: PAGE_SIZE, after },
        );
        events.push(...result.events);
        /** The last event with a verdict. Events without one cannot move the cursor. */
        const last = result.events.findLast((event) => event.verdict !== undefined)?.verdict;
        if (result.events.length < PAGE_SIZE || !last) break;
        after = { ...after, after_record_time: last.record_time };
      }
      return events;
    },
  };
}

/** The Scan client the rewards module uses. */
export type ScanClient = ReturnType<typeof createScanClient>;
