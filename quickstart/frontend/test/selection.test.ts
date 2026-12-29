// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { expect, test } from 'vitest';
import { selectedItem, selectedLicense } from '../src/lifecycle/selection';
import type { License } from '../src/openapi';
import type { AppInstallUnified } from '../src/types';

function item(status: AppInstallUnified['status'], user: string): AppInstallUnified {
  return {
    status,
    contractId: `${status}-${user}`,
    provider: 'app_provider::1220aa',
    user,
    meta: { data: {} },
    numLicensesCreated: 0,
  };
}

test('the picked item stays selected while it exists, even when it is not first', () => {
  const picked = item('REQUEST', 'alice::1220bb');
  expect(selectedItem([item('INSTALL', 'bob::1220cc'), picked], picked)).toBe(picked);
});

test('after the picked request is accepted, the selection follows the user to the installation', () => {
  const picked = item('REQUEST', 'alice::1220bb');
  const installation = item('INSTALL', 'alice::1220bb');
  expect(selectedItem([item('INSTALL', 'bob::1220cc'), installation], picked)).toBe(installation);
});

function license(contractId: string, user: string, licenseNum: number): License {
  return {
    contractId,
    provider: 'app_provider::1220aa',
    user,
    params: {},
    expiresAt: '2026-12-21T09:00:00Z',
    licenseNum,
  };
}

test('after a renewal, the selection follows the picked license to its new contract', () => {
  const picked = license('before-renewal', 'alice::1220bb', 2);
  const renewed = license('after-renewal', 'alice::1220bb', 2);
  const others = [license('a', 'alice::1220bb', 1), license('b', 'bob::1220cc', 2)];
  expect(selectedLicense([...others, renewed], picked)).toBe(renewed);
});

test('after the picked license is archived, the selection falls back to the first license', () => {
  const first = license('first', 'alice::1220bb', 1);
  const picked = license('archived', 'alice::1220bb', 3);
  expect(selectedLicense([first, license('second', 'alice::1220bb', 2)], picked)).toBe(first);
});
