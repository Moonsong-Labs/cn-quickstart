// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { expect, test } from 'vitest';
import { DEFAULT_RENEWAL_TERMS, toRenewRequest } from '../src/lifecycle/renewalTerms';

test('the request carries each term, and the description names the license and the extension', () => {
  const terms = { fee: '0.5', extension: '1d', payIn: '10m', renewIn: '20m' };
  expect(toRenewRequest(terms, 7)).toEqual({
    licenseFeeCc: 0.5,
    licenseExtensionDuration: 'P1D',
    prepareUntilDuration: 'PT10M',
    settleBeforeDuration: 'PT20M',
    description: 'Renewal of license #7 for 1 day',
  });
});

test.each(['0', '-1', '', '1e400'])('a fee of %j makes no request', (fee) => {
  expect(toRenewRequest({ ...DEFAULT_RENEWAL_TERMS, fee }, 1)).toBeNull();
});

test.each([{ extension: '0d' }, { payIn: '0m' }])('the terms %j make no request', (terms) => {
  expect(toRenewRequest({ ...DEFAULT_RENEWAL_TERMS, ...terms }, 1)).toBeNull();
});

test.each([
  ['90m', '1h'],
  ['60m', '1h'],
])('a payment in %j and a renewal in %j make no request', (payIn, renewIn) => {
  expect(toRenewRequest({ ...DEFAULT_RENEWAL_TERMS, payIn, renewIn }, 1)).toBeNull();
});
