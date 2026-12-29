// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { expect, test } from 'vitest';
import { appendCreatedTenant } from '../src/stores/appendCreatedTenant';

test('two tenants that share a client ID both stay in the list', () => {
  const first = { tenantId: 'TenantA', clientId: 'shared', issuerUrl: 'https://a.example' };
  const second = { tenantId: 'TenantB', clientId: 'shared', issuerUrl: 'https://b.example' };
  expect(appendCreatedTenant([first], second)).toEqual([first, second]);
});

test('a tenant that a refresh already listed is not listed twice', () => {
  const listed = [{ tenantId: 'TenantA' }];
  expect(appendCreatedTenant(listed, { tenantId: 'TenantA' })).toEqual(listed);
});
