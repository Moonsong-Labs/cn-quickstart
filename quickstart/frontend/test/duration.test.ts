// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { expect, test } from 'bun:test';
import { isPositiveDuration, toISO_8601 } from '../src/utils/duration';

test.each([
  ['1s', 'PT1S'],
  ['20m', 'PT20M'],
  ['2h', 'PT2H'],
  ['30d', 'P30D'],
  ['0001d', 'P1D'],
])('accepts %s and converts it to %s', (duration, isoDuration) => {
  expect(isPositiveDuration(duration)).toBe(true);
  expect(toISO_8601(duration)).toBe(isoDuration);
});

test.each([
  ['zero', '0m'],
  ['all-zero digits', '000d'],
  ['empty input', ''],
  ['missing unit', '20'],
  ['unsupported unit', '1w'],
  ['negative value', '-1m'],
  ['fractional value', '1.5h'],
  ['multiple units', '1h30m'],
  ['scientific notation', '1e+21s'],
])('rejects %s (%j)', (_condition, duration) => {
  expect(isPositiveDuration(duration)).toBe(false);
});

test('throws when converting an invalid duration format', () => {
  expect(() => toISO_8601('20w')).toThrow('Invalid duration format');
});

test('rejects a digit sequence that overflows the JavaScript number range', () => {
  expect(isPositiveDuration(`${'9'.repeat(400)}d`)).toBe(false);
});
