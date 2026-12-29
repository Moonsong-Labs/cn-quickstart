// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { expect, test } from 'vitest';
import { isPositiveDuration, toISO_8601 } from '../src/utils/duration';

test.each([
  ['1s', 'PT1S'],
  ['20m', 'PT20M'],
  ['2h', 'PT2H'],
  ['30d', 'P30D'],
])('converts %s to %s', (duration, isoDuration) => {
  expect(toISO_8601(duration)).toBe(isoDuration);
});

test.each([
  ['zero', '0m'],
  ['a missing unit', '20'],
  ['a unit that the API does not take', '1w'],
  ['a fraction', '1.5h'],
  ['a number in scientific notation', '1e+21s'],
  ['more digits than a number can hold', `${'9'.repeat(400)}d`],
])('rejects %s', (_case, duration) => {
  expect(isPositiveDuration(duration)).toBe(false);
});
