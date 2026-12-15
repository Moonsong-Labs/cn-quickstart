// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import type { ScanClient, ScanEvent } from '../../integrations/scan/client.ts';

/** How far back the page looks for activity and rounds, in minutes. */
export const WINDOW_MINUTES = 30;

/** How the App Provider took part in a transaction, which decides what it earns. */
export type RewardRole = 'submitted' | 'confirmed' | 'observed';

/** One licensing transaction and the traffic it counted for the App Provider. */
export interface RewardActivity {
  updateId: string;
  recordTime: string;
  action: string;
  submitter: 'App Provider' | 'App User';
  role: RewardRole;
  providerBytes: number;
  totalBytes: number;
  round?: number;
}

/** Where a round stands for the App Provider. */
export type RoundStatus = 'open' | 'closed' | 'coupon' | 'minted' | 'expired';

/** One round in which the App Provider had traffic, and its coupon once there is one. */
export interface RewardRound {
  round: number;
  status: RoundStatus;
  providerBytes: number;
  licensingBytes: number;
  amountCc?: string;
  expiresAt?: string;
}

/** The response of `GET /rewards`. */
export interface AppRewards {
  featured: boolean;
  trafficBased: boolean;
  roundSeconds: number;
  windowMinutes: number;
  mintedCc: string;
  activity: RewardActivity[];
  rounds: RewardRound[];
}

/**
 * One of the App Provider's reward coupons, active or archived.
 * `archivedAt` is absent while the coupon waits to be minted.
 */
export interface RewardCoupon {
  round: number;
  amount: string;
  expiresAt: string;
  archivedAt?: string;
}

/** A ledger event reduced to what names a licensing step: its template, and the choice when it is an exercise. */
export interface LedgerEventSummary {
  /** `Module:Entity`, without the package. */
  template: string;
  /** The exercised choice. Absent for a created contract. */
  choice?: string;
}

/** Names for exercised licensing choices, keyed by `Module:Entity` and choice. */
const CHOICE_NAMES: Record<string, string> = {
  'Licensing.AppInstall:AppInstallRequest/AppInstallRequest_Accept': 'Accept install request',
  'Licensing.AppInstall:AppInstallRequest/AppInstallRequest_Reject': 'Reject install request',
  'Licensing.AppInstall:AppInstall/AppInstall_CreateLicense': 'Create license',
  'Licensing.AppInstall:AppInstall/AppInstall_Cancel': 'Cancel install',
  'Licensing.License:License/License_Renew': 'Request license renewal',
  'Licensing.License:License/License_Expire': 'Expire license',
  'Licensing.License:LicenseRenewalRequest/LicenseRenewalRequest_CompleteRenewal':
    'Complete license renewal',
  'Splice.Api.Token.AllocationRequestV2:AllocationRequest/AllocationRequest_Withdraw':
    'Withdraw license renewal',
  'Splice.Api.Token.AllocationInstructionV2:AllocationFactory/AllocationFactory_Allocate':
    'Pay for license renewal',
};

/**
 * Names the licensing step a transaction performed, from its events in order. The first exercise with a known
 * name wins. A transaction that creates an `AppInstallRequest` is the App User's install request. Any other
 * exercise on one, such as a plain archive, is not a step.
 * Returns null for anything else, such as the validator's own background transactions.
 */
export function nameLicensingStep(events: readonly LedgerEventSummary[]): string | null {
  for (const event of events) {
    if (event.choice === undefined) continue;
    /** The step's name, when this exercise is one the licensing flow performs. */
    const name = CHOICE_NAMES[`${event.template}/${event.choice}`];
    if (name) return name;
  }
  if (
    events.some(
      (event) =>
        event.template === 'Licensing.AppInstall:AppInstallRequest' && event.choice === undefined,
    )
  )
    return 'Request app install';
  return null;
}

/**
 * The App Provider's part in a transaction, from Scan's verdict: it submitted it, it confirmed it as a
 * signatory, or it only saw it.
 */
export function providerRole(
  verdict: NonNullable<ScanEvent['verdict']>,
  provider: string,
): RewardRole {
  if (verdict.submitting_parties.includes(provider)) return 'submitted';
  const confirms = (verdict.transaction_views?.views ?? []).some((view) =>
    view.confirming_parties.some((group) => group.parties.includes(provider)),
  );
  return confirms ? 'confirmed' : 'observed';
}

/** True when the App Provider saw the transaction, so its own ledger can name it. */
export function providerSaw(event: ScanEvent, provider: string): boolean {
  return (
    (event.verdict?.transaction_views?.views ?? []).some((view) =>
      view.informees.includes(provider),
    ) || (event.app_activity_records?.records ?? []).some((record) => record.party === provider)
  );
}

/** Bytes that Scan counted for `provider` in one event. Zero when it counted none. */
function providerWeight(event: ScanEvent, provider: string): number {
  return (event.app_activity_records?.records ?? [])
    .filter((record) => record.party === provider)
    .reduce((sum, record) => sum + record.weight, 0);
}

/**
 * Adds decimal strings exactly, for Canton Coin amounts with up to 10 decimals. Returns a string with
 * 10 decimals, so `'1.5'` and `'2'` give `'3.5000000000'`.
 */
export function sumDecimals(amounts: readonly string[]): string {
  /** Scale of Daml's `Decimal`. */
  const scale = 10;
  const total = amounts.reduce((sum, amount) => {
    const [whole, fraction = ''] = amount.split('.');
    return sum + BigInt(whole + fraction.padEnd(scale, '0').slice(0, scale));
  }, 0n);
  const digits = total.toString().padStart(scale + 1, '0');
  return `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
}

/** Everything `buildRewards` combines into the response. */
export interface RewardInputs {
  provider: string;
  featured: boolean;
  trafficBased: boolean;
  roundSeconds: number;
  /** Rounds that still count traffic. */
  openRounds: ReadonlySet<number>;
  /** Scan events of the window, oldest first. */
  events: readonly ScanEvent[];
  /** The licensing step of each update the App Provider saw, or null when it is not a licensing step. */
  steps: ReadonlyMap<string, string | null>;
  coupons: readonly RewardCoupon[];
  /** When the response is made. A coupon not minted by then and past its expiry counts as expired. */
  now: Date;
}

/**
 * Combines Scan's events, the App Provider's names for them and its coupons into the page's response.
 * Activity lists only licensing steps, newest first. Rounds list every round with traffic for the App Provider,
 * newest first. A coupon archived before it expired counts as minted. One archived later, or still active
 * after its expiry, expired. `mintedCc`
 * adds up the minted coupons of the listed rounds.
 */
export function buildRewards(inputs: RewardInputs): AppRewards {
  const { provider } = inputs;
  const activity: RewardActivity[] = [];
  /** Traffic per round: all of it, and the part from licensing steps. */
  const traffic = new Map<number, { providerBytes: number; licensingBytes: number }>();

  for (const event of inputs.events) {
    const verdict = event.verdict;
    if (!verdict) continue;
    const bytes = providerWeight(event, provider);
    const round = event.app_activity_records?.round_number;
    const step = inputs.steps.get(verdict.update_id) ?? null;
    if (bytes > 0 && round !== undefined) {
      const totals = traffic.get(round) ?? { providerBytes: 0, licensingBytes: 0 };
      totals.providerBytes += bytes;
      if (step) totals.licensingBytes += bytes;
      traffic.set(round, totals);
    }
    if (!step) continue;
    const role = providerRole(verdict, provider);
    activity.push({
      updateId: verdict.update_id,
      recordTime: verdict.record_time,
      action: step,
      submitter: role === 'submitted' ? 'App Provider' : 'App User',
      role,
      providerBytes: bytes,
      totalBytes: event.traffic_summary?.total_traffic_cost ?? bytes,
      ...(bytes > 0 && round !== undefined && { round }),
    });
  }

  /** The coupon for each round. The provider gets one per round at most. */
  const couponByRound = new Map(inputs.coupons.map((coupon) => [coupon.round, coupon]));
  const minted: string[] = [];
  const rounds: RewardRound[] = [...traffic.entries()]
    .sort(([a], [b]) => b - a)
    .map(([round, totals]) => {
      const coupon = couponByRound.get(round);
      if (inputs.openRounds.has(round)) return { round, status: 'open', ...totals };
      if (!coupon) return { round, status: 'closed', ...totals };
      if (coupon.archivedAt === undefined && Date.parse(coupon.expiresAt) <= inputs.now.getTime())
        return { round, status: 'expired', ...totals, amountCc: coupon.amount };
      if (coupon.archivedAt === undefined)
        return {
          round,
          status: 'coupon',
          ...totals,
          amountCc: coupon.amount,
          expiresAt: coupon.expiresAt,
        };
      /** Archived before its expiry means the wallet minted it. */
      const wasMinted = Date.parse(coupon.archivedAt) < Date.parse(coupon.expiresAt);
      if (wasMinted) minted.push(coupon.amount);
      return {
        round,
        status: wasMinted ? 'minted' : 'expired',
        ...totals,
        amountCc: coupon.amount,
      };
    });

  return {
    featured: inputs.featured,
    trafficBased: inputs.trafficBased,
    roundSeconds: inputs.roundSeconds,
    windowMinutes: WINDOW_MINUTES,
    mintedCc: sumDecimals(minted),
    activity: activity.reverse(),
    rounds,
  };
}

/** What `loadRewards` reads from: Scan, the App Provider's ledger, and its coupons. */
export interface RewardSources {
  scan: ScanClient;
  /** The events of one update the App Provider saw. Null when its ledger has no such update. */
  readUpdate: (updateId: string) => Promise<LedgerEventSummary[] | null>;
  /** The App Provider's coupons created since the given time, active or archived. */
  listCoupons: (since: Date) => Promise<RewardCoupon[]>;
}

/**
 * Reads the App Provider's rewards for the last `WINDOW_MINUTES`. Each update is named once and the name is kept
 * in `stepCache`, because an update never changes. Names of updates that left the window are dropped from it,
 * so the cache holds one window at most. Scan, ledger and coupon failures reject the promise.
 */
export async function loadRewards(
  sources: RewardSources,
  provider: string,
  stepCache: Map<string, string | null>,
  now: Date = new Date(),
): Promise<AppRewards> {
  const since = new Date(now.getTime() - WINDOW_MINUTES * 60_000);
  const [featured, config, openRounds, events, coupons] = await Promise.all([
    sources.scan.isFeatured(provider),
    sources.scan.getRewardConfig(),
    sources.scan.getOpenRounds(),
    sources.scan.listEventsSince(since),
    sources.listCoupons(since),
  ]);

  /** Every update in the window. */
  const inWindow = new Set(events.flatMap((event) => event.verdict?.update_id ?? []));
  for (const updateId of stepCache.keys()) if (!inWindow.has(updateId)) stepCache.delete(updateId);
  /**
   * This request's names, copied from the cache now. A concurrent request that prunes the cache cannot take a
   * name this one needs.
   */
  const steps = new Map(stepCache);

  /** Updates the App Provider saw and has not named yet. */
  const unnamed = events
    .filter((event) => event.verdict && providerSaw(event, provider))
    .map((event) => event.verdict?.update_id as string)
    .filter((updateId) => !steps.has(updateId));
  await Promise.all(
    unnamed.map(async (updateId) => {
      /** The update's events, or null when the App Provider's ledger has no such update. */
      const updateEvents = await sources.readUpdate(updateId);
      /** The step's name, or null when it is not a licensing step. */
      const name = updateEvents === null ? null : nameLicensingStep(updateEvents);
      steps.set(updateId, name);
      stepCache.set(updateId, name);
    }),
  );

  return buildRewards({
    provider,
    featured,
    trafficBased: config.trafficBased,
    roundSeconds: config.roundSeconds,
    openRounds,
    events,
    steps,
    coupons,
    now,
  });
}
