// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { expect, test } from 'vitest';
import { licenseStage } from '../src/lifecycle/licenseStage';
import type { License, LicenseRenewalRequest } from '../src/openapi';

const provider = 'app_provider::1220aa';
const user = 'alice::1220bb';

function request(
  contractId: string,
  overrides: Partial<LicenseRenewalRequest> = {},
): LicenseRenewalRequest {
  return {
    contractId,
    provider,
    user,
    uuid: 'license-uuid',
    licenseNum: 1,
    licenseFeeAmount: 100,
    licenseFeeInstrument: 'Amulet',
    licenseExtensionDuration: '30 days',
    requestedAt: '2026-12-21T10:00:00Z',
    settleBefore: '2026-12-21T10:20:00Z',
    description: 'Renewal of license #1 for 30 days',
    requestId: `request-${contractId}`,
    settleDeadlinePassed: false,
    ...overrides,
  };
}

function license(isExpired: boolean, ...renewalRequests: LicenseRenewalRequest[]): License {
  return {
    contractId: 'license',
    provider,
    user,
    params: {},
    expiresAt: '2026-12-21T09:00:00Z',
    uuid: 'license-uuid',
    licenseNum: 1,
    isExpired,
    renewalRequests,
  };
}

test('a license with no payment request waits for the provider only when it is expired', () => {
  expect(licenseStage(license(true), 'provider')).toMatchObject({
    status: 'expired',
    turn: 'provider',
    note: 'requestPayment',
  });
  expect(licenseStage(license(true), 'user').note).toBe('awaitingRequest');
  expect(licenseStage(license(false), 'provider')).toMatchObject({
    status: 'active',
    turn: null,
    note: 'extendLicense',
  });
  expect(licenseStage(license(false), 'user').note).toBe('nothingDue');
});

test('only the provider requests payments, and both roles archive a license only when it is expired', () => {
  expect(licenseStage(license(true), 'provider').actions).toEqual(['requestPayment', 'archive']);
  expect(licenseStage(license(false), 'provider').actions).toEqual(['requestPayment']);
  expect(licenseStage(license(true), 'user').actions).toEqual(['archive']);
  expect(licenseStage(license(false), 'user').actions).toEqual([]);
});

test('nobody archives a license while a payment request is open', () => {
  const open = [request('a'), request('a', { allocationCid: 'allocation' })];
  for (const item of open) {
    expect(licenseStage(license(true, item), 'provider').actions).toEqual(['requestPayment']);
    expect(licenseStage(license(true, item), 'user').actions).toEqual([]);
  }
  const late = request('a', { settleDeadlinePassed: true });
  expect(licenseStage(license(true, late), 'user').actions).toEqual(['archive']);
});

test('the user pays a due request, and the provider can only withdraw it', () => {
  const item = license(true, request('a'));
  const forUser = licenseStage(item, 'user');
  expect(forUser).toMatchObject({ turn: 'user', note: 'pay' });
  expect(forUser.payments[0]).toMatchObject({ status: 'due', actions: ['pay'] });
  const forProvider = licenseStage(item, 'provider');
  expect(forProvider).toMatchObject({ turn: 'user', note: 'awaitingPayment' });
  expect(forProvider.payments[0].actions).toEqual(['withdraw']);
});

test('the provider completes a paid renewal, and the user has nothing to do', () => {
  const item = license(true, request('a', { allocationCid: 'allocation' }));
  const forProvider = licenseStage(item, 'provider');
  expect(forProvider).toMatchObject({ turn: 'provider', note: 'completeRenewal' });
  expect(forProvider.payments[0].actions).toEqual(['completeRenewal', 'withdraw']);
  const forUser = licenseStage(item, 'user');
  expect(forUser).toMatchObject({ turn: 'provider', note: 'awaitingRenewal' });
  expect(forUser.payments[0]).toMatchObject({ status: 'paid', actions: [] });
});

test('after the deadline, nobody can pay or complete a request, even when it is paid', () => {
  const missed = request('a', { settleDeadlinePassed: true });
  const uncollected = request('a', { settleDeadlinePassed: true, allocationCid: 'allocation' });
  for (const late of [missed, uncollected]) {
    const forProvider = licenseStage(license(true, late), 'provider');
    expect(forProvider).toMatchObject({ turn: 'provider', note: 'requestAgain' });
    expect(forProvider.payments[0]).toMatchObject({ status: 'expired', actions: ['withdraw'] });
  }
  expect(licenseStage(license(true, missed), 'user')).toMatchObject({ note: 'deadlineMissed' });
  const forUser = licenseStage(license(true, uncollected), 'user');
  expect(forUser).toMatchObject({ note: 'reclaimPayment' });
  expect(forUser.payments[0].actions).toEqual([]);
});

test('the newest request comes first, but a request past its deadline comes after the live ones', () => {
  const item = license(
    true,
    request('oldest', { requestedAt: '2026-12-21T10:00:00Z', allocationCid: 'allocation' }),
    request('older', { requestedAt: '2026-12-21T10:05:00.5Z' }),
    request('newest', { requestedAt: '2026-12-21T10:10:00Z', settleDeadlinePassed: true }),
  );
  const stage = licenseStage(item, 'user');
  expect(stage.payments.map(({ request }) => request.contractId)).toEqual([
    'older',
    'oldest',
    'newest',
  ]);
  expect(stage).toMatchObject({ turn: 'user', note: 'pay' });
});

test('a request that two allocations fund shows once', () => {
  const item = license(
    true,
    request('a', { allocationCid: 'allocation-1' }),
    request('a', { allocationCid: 'allocation-2' }),
  );
  expect(licenseStage(item, 'provider').payments).toHaveLength(1);
});
