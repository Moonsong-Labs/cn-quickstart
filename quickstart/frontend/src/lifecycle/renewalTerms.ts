// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import type { LicenseRenewRequest } from '../openapi';
import {
  formatDuration,
  isLongerDuration,
  isPositiveDuration,
  toISO_8601,
} from '../utils/duration';

/** The terms of a payment request, as the App Provider types them. */
export interface RenewalTerms {
  /** The fee in CC. */
  fee: string;
  /** The time that the payment adds to the license, such as `30d`. */
  extension: string;
  /** The time that the user has to pay, such as `10m`. It starts at the request. */
  payIn: string;
  /** The time that the provider has to renew, such as `20m`. It also starts at the request. */
  renewIn: string;
}

/** The terms of a payment request before the App Provider edits them. */
export const DEFAULT_RENEWAL_TERMS: RenewalTerms = {
  fee: '100',
  extension: '30d',
  payIn: '10m',
  renewIn: '20m',
};

/** True for a finite amount above zero. */
export function isPositiveFee(fee: string): boolean {
  const amount = Number(fee);
  return Number.isFinite(amount) && amount > 0;
}

/**
 * The API request for these terms, or `null` when one of them is not valid. The contract requires
 * that the time to pay ends before the time to renew. The user's wallet shows the description as the
 * reason for the payment.
 */
export function toRenewRequest(
  { fee, extension, payIn, renewIn }: RenewalTerms,
  licenseNum: number,
): LicenseRenewRequest | null {
  const hasValidTimes =
    [extension, payIn, renewIn].every(isPositiveDuration) && isLongerDuration(renewIn, payIn);
  if (!isPositiveFee(fee) || !hasValidTimes) return null;
  return {
    licenseFeeCc: Number(fee),
    licenseExtensionDuration: toISO_8601(extension),
    prepareUntilDuration: toISO_8601(payIn),
    settleBeforeDuration: toISO_8601(renewIn),
    description: `Renewal of license #${licenseNum} for ${formatDuration(extension)}`,
  };
}
