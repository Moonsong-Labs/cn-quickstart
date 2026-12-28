// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { expect, test } from 'vitest';
import { DEFAULT_RENEWAL_TERMS, toRenewRequest } from '../src/lifecycle/renewalTerms';

test('the request carries each term, and the description names the license and the extension', () => {
  expect(toRenewRequest({ fee: '0.5', extension: '1d', settleIn: '20m' }, 7)).toEqual({
    licenseFeeCc: 0.5,
    licenseExtensionDuration: 'P1D',
    settleBeforeDuration: 'PT20M',
    description: 'Renewal of license #7 for 1 day',
  });
});

test.each(['0', '-1', '', '1e400'])('a fee of %j makes no request', (fee) => {
  expect(toRenewRequest({ ...DEFAULT_RENEWAL_TERMS, fee }, 1)).toBeNull();
});
