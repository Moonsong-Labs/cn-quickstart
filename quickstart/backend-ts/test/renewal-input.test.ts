// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { expect, test } from 'vitest';
import { parseRenewalRequest, renewalTimestamps } from '../src/modules/licenses/renewal-input.ts';

/** Builds a renewal body. The fee is inserted as a raw JSON token, and the other fields are escaped. */
function request(
  licenseFeeCc: string,
  licenseExtensionDuration = 'P30D',
  settleBeforeDuration = 'PT2H',
  description = 'Renewal request',
) {
  return `{"licenseFeeCc":${licenseFeeCc},"licenseExtensionDuration":${JSON.stringify(licenseExtensionDuration)},"settleBeforeDuration":${JSON.stringify(settleBeforeDuration)},"description":${JSON.stringify(description)}}`;
}

test('Preserves exact decimal fee values from JSON number tokens', () => {
  expect(parseRenewalRequest(request('0.1234567890'))).toMatchObject({
    ok: true,
    feeAmount: '0.1234567890',
    extensionMicros: '2592000000000',
    settlementMicros: 7_200_000_000n,
  });
  expect(parseRenewalRequest(request('1234567890123456789012345678.1234567890'))).toMatchObject({
    ok: true,
    feeAmount: '1234567890123456789012345678.1234567890',
  });
  expect(parseRenewalRequest(request('1.2345678900e-1'))).toMatchObject({
    ok: true,
    feeAmount: '0.1234567890',
  });
  expect(parseRenewalRequest(request('1.000000000000'))).toMatchObject({
    ok: true,
    feeAmount: '1.0000000000',
  });
});

test.each([
  ['zero fee', '0'],
  ['negative fee', '-0.01'],
  ['fee beyond Decimal 10 scale', '0.00000000001'],
  ['fee beyond Decimal precision', '12345678901234567890123456789'],
  ['fee rounded by JavaScript binary floating point', '0.10000000000000001'],
  ['non-finite numeric result', '1e400'],
])('Rejects %s', (_label, fee) => {
  expect(parseRenewalRequest(request(fee)).ok).toBe(false);
});

test('Handles long runs of fee zeros without blocking the event loop', () => {
  const zeros = '0'.repeat(200_000);
  const startedAt = performance.now();
  expect(parseRenewalRequest(request(`1.${zeros}1`)).ok).toBe(false);
  expect(parseRenewalRequest(request(`1.${zeros}`))).toMatchObject({
    ok: true,
    feeAmount: '1.0000000000',
  });
  expect(performance.now() - startedAt).toBeLessThan(1_000);
});

test('Rejects quoted fee numbers and incomplete fields while tolerating unknown fields', () => {
  for (const body of [
    request('"1.0"'),
    '{}',
    request('1.0').replace(',"description":"Renewal request"', ''),
    '[]',
    'null',
    '{invalid',
  ]) {
    expect(parseRenewalRequest(body).ok).toBe(false);
  }
  expect(
    parseRenewalRequest(request('1.0').replace('{', '{"extra":{"licenseFeeCc":999},')),
  ).toMatchObject({
    ok: true,
    feeAmount: '1.0',
  });
});

test('Accepts an empty description and converts ISO durations to exact microseconds', () => {
  expect(
    parseRenewalRequest(request('1', 'PT1.123456789S', 'P1DT2H3M4.123456789S', '')),
  ).toMatchObject({
    ok: true,
    extensionMicros: '1123456',
    settlementMicros: 93_784_123_456n,
    description: '',
  });
  expect(parseRenewalRequest(request('1', 'PT-1.5S', 'PT2H'))).toMatchObject({
    ok: false,
    message: 'licenseExtensionDuration must be a positive duration of at least one microsecond',
  });
  expect(parseRenewalRequest(request('1', 'PT0.000000999S', 'PT2H')).ok).toBe(false);
  expect(parseRenewalRequest(request('1', 'PT0.000001S', 'PT0.000000999S')).ok).toBe(false);
  expect(parseRenewalRequest(request('1', 'P1M', 'PT2H')).ok).toBe(false);
  expect(parseRenewalRequest(request('1', 'P1Y', 'PT2H')).ok).toBe(false);
  expect(parseRenewalRequest(request('1', 'P1DT', 'PT2H')).ok).toBe(false);
  expect(parseRenewalRequest(request('1', 'PT1.1234567890S', 'PT2H')).ok).toBe(false);
});

test('Rejects renewal durations that exceed Java duration nanosecond precision', () => {
  expect(parseRenewalRequest(request('1', 'PT9223372036.854775807S', 'PT1S'))).toMatchObject({
    ok: true,
    extensionMicros: '9223372036854775',
  });
  expect(parseRenewalRequest(request('1', 'PT9223372036.854775808S', 'PT1S'))).toMatchObject({
    ok: false,
    message: 'licenseExtensionDuration is too large',
  });
  expect(parseRenewalRequest(request('1', 'P1D', 'PT-1S')).ok).toBe(false);
  expect(parseRenewalRequest(request('1', 'P+1DT+2H', 'PT+2H'))).toMatchObject({
    ok: true,
    extensionMicros: '93600000000',
    settlementMicros: 7_200_000_000n,
  });
  expect(parseRenewalRequest(request('1', 'PT1.S', 'PT1,S'))).toMatchObject({
    ok: true,
    extensionMicros: '1000000',
    settlementMicros: 1_000_000n,
  });
});

test.each(['PT3000000000000000H-180000000000000000M1S', 'PT-1H1M9223372036854775807S'])(
  'Rejects intermediate Java duration overflow in %s',
  (duration) => {
    expect(parseRenewalRequest(request('1', duration, 'PT1H')).ok).toBe(false);
    expect(parseRenewalRequest(request('1', 'P1D', duration)).ok).toBe(false);
  },
);

test('Produces microsecond timestamps and rejects years outside 0001 through 9999', () => {
  expect(renewalTimestamps(1_234n, Date.UTC(2026, 0, 1))).toEqual({
    requestedAt: '2026-01-01T00:00:00.000000Z',
    settleBefore: '2026-01-01T00:00:00.001234Z',
  });
  expect(renewalTimestamps(1_000_000n, Date.UTC(2026, 0, 1))).toEqual({
    requestedAt: '2026-01-01T00:00:00.000000Z',
    settleBefore: '2026-01-01T00:00:01.000000Z',
  });
  expect(renewalTimestamps(1_000_000n, Date.UTC(2026, 0, 1) + 456)).toEqual({
    requestedAt: '2026-01-01T00:00:00.456000Z',
    settleBefore: '2026-01-01T00:00:01.456000Z',
  });
  expect(renewalTimestamps(1n, -62_135_596_800_000)).toEqual({
    requestedAt: '0001-01-01T00:00:00.000000Z',
    settleBefore: '0001-01-01T00:00:00.000001Z',
  });
  expect(renewalTimestamps(1n, -62_135_596_800_001)).toBeUndefined();
  expect(renewalTimestamps(1n, Date.UTC(9999, 0, 1))).toBeDefined();
  expect(renewalTimestamps(1_000_000n, 253_402_300_799_999)).toBeUndefined();
  expect(renewalTimestamps(1_000_000n, Number.NaN)).toBeUndefined();
});
