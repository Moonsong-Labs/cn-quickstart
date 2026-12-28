// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import type { LicenseRenewRequest } from '../openapi';
import { formatDuration, isPositiveDuration, toISO_8601 } from '../utils/duration';

/** The terms of a payment request, as the App Provider types them. */
export interface RenewalTerms {
  /** The fee in CC. */
  fee: string;
  /** The time that the payment adds to the license, such as `30d`. */
  extension: string;
  /** The time in which the user must pay and the provider must renew, such as `20m`. */
  settleIn: string;
}

/** The terms of a payment request before the App Provider edits them. */
export const DEFAULT_RENEWAL_TERMS: RenewalTerms = {
  fee: '100',
  extension: '30d',
  settleIn: '20m',
};

/** True for a finite amount above zero. The ledger rejects any other fee. */
export function isPositiveFee(fee: string): boolean {
  const amount = Number(fee);
  return Number.isFinite(amount) && amount > 0;
}

/**
 * The API request for these terms, or `null` when one of them is not valid. The user's wallet shows
 * the description as the reason for the payment.
 */
export function toRenewRequest(
  { fee, extension, settleIn }: RenewalTerms,
  licenseNum: number,
): LicenseRenewRequest | null {
  if (!isPositiveFee(fee) || !isPositiveDuration(extension) || !isPositiveDuration(settleIn)) {
    return null;
  }
  return {
    licenseFeeCc: Number(fee),
    licenseExtensionDuration: toISO_8601(extension),
    settleBeforeDuration: toISO_8601(settleIn),
    description: `Renewal of license #${licenseNum} for ${formatDuration(extension)}`,
  };
}
