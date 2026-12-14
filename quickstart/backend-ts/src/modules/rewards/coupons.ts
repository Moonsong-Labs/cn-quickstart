// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import type { Pool } from 'pg';
import { PqsContractError } from '../../integrations/pqs/contracts.ts';
import type { RewardCoupon } from './index.ts';

/** The coupon template, in PQS's package-name form. */
const COUPON_TEMPLATE = 'splice-amulet:Splice.Amulet:RewardCouponV2';

/** A coupon row: the contract's arguments and, once archived, when that happened. */
interface CouponRow {
  payload: { provider: string; round: { number: string }; amount: string; expiresAt: string };
  archived_effective_at: Date | null;
}

/**
 * Creates the reader for `provider`'s reward coupons created since a time, active or archived. PQS returns
 * no rows, not an error, before the first coupon exists. A failed query throws a `PqsContractError`.
 */
export function createCouponReader(pqs: Pool, provider: string) {
  /** Lists the coupons created at or after `since`. */
  return async (since: Date): Promise<RewardCoupon[]> => {
    /** One row per coupon contract, archived or not. */
    const { rows } = await pqs
      .query<CouponRow>(
        `SELECT payload, archived_effective_at FROM creates($1)
         WHERE payload->>'provider' = $2 AND created_effective_at >= $3`,
        [COUPON_TEMPLATE, provider, since],
      )
      .catch((cause: unknown) => {
        throw new PqsContractError(
          'query',
          `Failed to list PQS contracts for ${COUPON_TEMPLATE}`,
          cause,
        );
      });
    return rows.map(({ payload, archived_effective_at }) => ({
      round: Number(payload.round.number),
      amount: payload.amount,
      expiresAt: new Date(payload.expiresAt).toISOString(),
      ...(archived_effective_at && { archivedAt: archived_effective_at.toISOString() }),
    }));
  };
}
