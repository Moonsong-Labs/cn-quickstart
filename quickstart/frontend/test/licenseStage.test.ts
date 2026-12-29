// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { licenseStage } from '../src/lifecycle/licenseStage';
import type { License, LicenseRenewalRequest } from '../src/openapi';

const provider = 'app_provider::1220aa';
const user = 'alice::1220bb';

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-21T10:00:00Z') });
});

afterEach(() => {
  vi.useRealTimers();
});

function request(
  contractId: string,
  overrides: Partial<LicenseRenewalRequest> = {},
): LicenseRenewalRequest {
  return {
    contractId,
    provider,
    user,
    licenseNum: 1,
    licenseFeeAmount: 100,
    licenseFeeInstrument: 'Amulet',
    licenseExtensionDuration: '30 days',
    requestedAt: '2026-12-21T09:55:00Z',
    prepareUntil: '2026-12-21T10:05:00Z',
    settleBefore: '2026-12-21T10:15:00Z',
    description: 'Renewal of license #1 for 30 days',
    requestId: `request-${contractId}`,
    ...overrides,
  };
}

/** A request that nobody paid in time. */
function missedRequest(contractId: string, overrides: Partial<LicenseRenewalRequest> = {}) {
  return request(contractId, { prepareUntil: '2026-12-21T09:59:00Z', ...overrides });
}

/** A request that the user paid, and that the provider did not complete in time. */
function uncollectedRequest(contractId: string) {
  return request(contractId, {
    prepareUntil: '2026-12-21T09:58:00Z',
    settleBefore: '2026-12-21T09:59:00Z',
    allocationCid: 'allocation',
  });
}

function license(isExpired: boolean, ...renewalRequests: LicenseRenewalRequest[]): License {
  return {
    contractId: 'license',
    provider,
    user,
    params: {},
    expiresAt: isExpired ? '2026-12-21T09:00:00Z' : '2027-01-20T09:00:00Z',
    licenseNum: 1,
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
  expect(licenseStage(license(true, missedRequest('a')), 'user').actions).toEqual(['archive']);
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

test('after the payment deadline, the provider can still complete a paid request', () => {
  const prepareUntil = '2026-12-21T09:59:00Z';
  const paid = request('a', { prepareUntil, allocationCid: 'allocation' });
  expect(licenseStage(license(true, paid), 'provider').payments[0]).toMatchObject({
    status: 'paid',
    deadline: paid.settleBefore,
    actions: ['completeRenewal', 'withdraw'],
  });
  const unpaid = request('a', { prepareUntil });
  expect(licenseStage(license(true, unpaid), 'user').payments[0]).toMatchObject({
    status: 'expired',
    deadline: prepareUntil,
    actions: [],
  });
});

test('after the last deadline, nobody can pay or complete a request, even when it is paid', () => {
  const missed = missedRequest('a');
  const uncollected = uncollectedRequest('a');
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

test('paid requests come first by deadline, then due and expired ones from the newest', () => {
  const at = (minute: number) => `2026-12-21T09:${minute}:00Z`;
  const item = license(
    true,
    missedRequest('expired-old', { requestedAt: at(10) }),
    missedRequest('expired-new', { requestedAt: at(50) }),
    request('due-old', { requestedAt: at(20) }),
    request('due-new', { requestedAt: '2026-12-21T09:20:00.5Z' }),
    request('paid-late', { settleBefore: '2026-12-21T10:30:00Z', allocationCid: 'allocation-1' }),
    request('paid-soon', { settleBefore: '2026-12-21T10:20:00Z', allocationCid: 'allocation-2' }),
  );
  expect(licenseStage(item, 'user').payments.map(({ request }) => request.contractId)).toEqual([
    'paid-soon',
    'paid-late',
    'due-new',
    'due-old',
    'expired-new',
    'expired-old',
  ]);
});

test('a paid request decides the next step, even when a newer request is due', () => {
  const item = license(
    true,
    request('paid', { allocationCid: 'allocation' }),
    request('due', { requestedAt: '2026-12-21T09:58:00Z' }),
  );
  expect(licenseStage(item, 'provider')).toMatchObject({
    turn: 'provider',
    note: 'completeRenewal',
  });
  expect(licenseStage(item, 'user')).toMatchObject({ turn: 'provider', note: 'awaitingRenewal' });
});

test('an active license with only expired requests asks nobody for a new payment', () => {
  const missed = missedRequest('missed', { requestedAt: '2026-12-21T09:58:00Z' });
  const item = license(false, missed);
  expect(licenseStage(item, 'provider')).toMatchObject({ turn: null, note: 'withdrawOldRequest' });
  expect(licenseStage(item, 'user')).toMatchObject({ turn: null, note: 'nothingDue' });

  expect(licenseStage(license(false, uncollectedRequest('a'), missed), 'user').note).toBe(
    'reclaimPayment',
  );
});

test('a request that two allocations fund shows once', () => {
  const item = license(
    true,
    request('a', { allocationCid: 'allocation-1' }),
    request('a', { allocationCid: 'allocation-2' }),
  );
  expect(licenseStage(item, 'provider').payments).toHaveLength(1);
});
