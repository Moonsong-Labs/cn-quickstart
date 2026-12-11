// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

/**
 * How the App Provider took part in a transaction, which decides what it earns.
 * `submitted`: it earns for all the traffic. `confirmed`: it shares the traffic with the other featured
 * apps that confirm. `observed`: it only sees the transaction and earns nothing.
 */
export type RewardRole = 'submitted' | 'confirmed' | 'observed';

/** One licensing transaction the App Provider's participant saw, with what it counted for. */
export type RewardActivity = {
  /** Ledger update ID. Scan lists the same ID, without the contents, because the transaction is private. */
  updateId: string;
  /** When the synchronizer recorded the transaction, as an ISO date. */
  recordTime: string;
  /** The licensing step, named from the choice or template in the App Provider's own ledger. */
  action: string;
  /** Who submitted the transaction. */
  submitter: 'App Provider' | 'App User';
  role: RewardRole;
  /** Bytes of traffic counted for the App Provider. Zero when it only observed. */
  providerBytes: number;
  /** Bytes of traffic the whole transaction used. */
  totalBytes: number;
  /** The mining round the traffic counted in. Absent when nothing counted. */
  round?: number;
};

/**
 * Where a round stands for the App Provider.
 * `open`: still counting traffic. `closed`: counting ended and the coupon is not issued yet.
 * `coupon`: the coupon exists and waits for the wallet to mint it. `minted`: the wallet turned it into CC.
 */
export type RoundStatus = 'open' | 'closed' | 'coupon' | 'minted';

/** One mining round in which the App Provider had traffic. */
export type RewardRound = {
  round: number;
  status: RoundStatus;
  /** Bytes counted for the App Provider in this round, from every transaction. */
  providerBytes: number;
  /** Bytes from the licensing transactions above. The rest is the validator's background traffic. */
  licensingBytes: number;
  /** Canton Coin on the coupon, as a decimal string. Absent until the coupon exists. */
  amountCc?: string;
  /** When an unminted coupon expires, as an ISO date. */
  expiresAt?: string;
};

/** Everything the Rewards page shows for the signed-in App Provider. */
export type AppRewards = {
  /** True when the App Provider holds a featured app right. */
  featured: boolean;
  /** True when the network pays app rewards by traffic. */
  trafficBased: boolean;
  /** Length of a mining round, in seconds. */
  roundSeconds: number;
  /** Canton Coin minted from coupons so far, as a decimal string. */
  mintedCc: string;
  /** Newest first. */
  activity: RewardActivity[];
  /** Newest first. */
  rounds: RewardRound[];
};

/** A time `minutes` before now, as an ISO date, so the mock reads as recent. */
function minutesAgo(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

/** Sample data for building the page before the backend endpoint exists. Numbers follow a LocalNet run. */
export const MOCK_REWARDS: AppRewards = {
  featured: true,
  trafficBased: true,
  roundSeconds: 60,
  mintedCc: '4115.4068',
  activity: [
    {
      updateId: '1220a4f1c3',
      recordTime: minutesAgo(1),
      action: 'Complete license renewal',
      submitter: 'App Provider',
      role: 'submitted',
      providerBytes: 6120,
      totalBytes: 6120,
      round: 41,
    },
    {
      updateId: '1220b7d2e8',
      recordTime: minutesAgo(2),
      action: 'Pay for license renewal',
      submitter: 'App User',
      role: 'observed',
      providerBytes: 0,
      totalBytes: 7430,
    },
    {
      updateId: '1220c9a011',
      recordTime: minutesAgo(3),
      action: 'Request license renewal',
      submitter: 'App Provider',
      role: 'submitted',
      providerBytes: 2810,
      totalBytes: 2810,
      round: 40,
    },
    {
      updateId: '1220d03b5c',
      recordTime: minutesAgo(5),
      action: 'Expire license',
      submitter: 'App User',
      role: 'confirmed',
      providerBytes: 1950,
      totalBytes: 1950,
      round: 38,
    },
    {
      updateId: '1220e5f7a2',
      recordTime: minutesAgo(6),
      action: 'Create license',
      submitter: 'App Provider',
      role: 'submitted',
      providerBytes: 2440,
      totalBytes: 2440,
      round: 37,
    },
    {
      updateId: '1220f6c4d9',
      recordTime: minutesAgo(7),
      action: 'Accept install request',
      submitter: 'App Provider',
      role: 'submitted',
      providerBytes: 2390,
      totalBytes: 2390,
      round: 36,
    },
    {
      updateId: '122011ab3e',
      recordTime: minutesAgo(8),
      action: 'Request app install',
      submitter: 'App User',
      role: 'observed',
      providerBytes: 0,
      totalBytes: 1620,
    },
  ],
  rounds: [
    { round: 41, status: 'open', providerBytes: 7480, licensingBytes: 6120 },
    { round: 40, status: 'closed', providerBytes: 4150, licensingBytes: 2810 },
    {
      round: 38,
      status: 'coupon',
      providerBytes: 3300,
      licensingBytes: 1950,
      amountCc: '1803.2051',
      expiresAt: minutesAgo(-36 * 60),
    },
    {
      round: 37,
      status: 'minted',
      providerBytes: 3790,
      licensingBytes: 2440,
      amountCc: '2071.0896',
    },
    {
      round: 36,
      status: 'minted',
      providerBytes: 3740,
      licensingBytes: 2390,
      amountCc: '2044.3172',
    },
  ],
};
