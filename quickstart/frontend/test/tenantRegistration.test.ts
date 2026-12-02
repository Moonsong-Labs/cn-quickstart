// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates.
// SPDX-License-Identifier: 0BSD

import { expect, test } from 'bun:test';
import { appendCreatedTenant } from '../src/stores/appendCreatedTenant';

test('two shared-secret tenants with null client ids both stay in the list', () => {
  /** Provider row already on screen, with the null client id the list returns. */
  const provider = { tenantId: 'AppProvider', clientId: null, issuerUrl: null };
  /** First created tenant. A null client id must still leave room for the next row. */
  const first = { tenantId: 'TenantA', clientId: null, issuerUrl: null };
  /** Second created tenant, also carrying a null client id. */
  const second = { tenantId: 'TenantB', clientId: null, issuerUrl: null };
  /** List after each creation, in the order the page would show. */
  const afterFirst = appendCreatedTenant([provider], first);
  const afterSecond = appendCreatedTenant(afterFirst, second);
  expect(afterSecond.map((row) => row.tenantId)).toEqual(['AppProvider', 'TenantA', 'TenantB']);
});

test('two OIDC tenants with the same client id on different issuers both stay in the list', () => {
  /** First issuer for the shared client id. */
  const first = {
    tenantId: 'TenantA',
    clientId: 'shared-client',
    issuerUrl: 'https://issuer.example/realms/a',
  };
  /** Second issuer for that same client id. */
  const second = {
    tenantId: 'TenantB',
    clientId: 'shared-client',
    issuerUrl: 'https://issuer.example/realms/b',
  };
  expect(appendCreatedTenant(appendCreatedTenant([], first), second)).toEqual([first, second]);
});

test('empty client ids do not hide the next shared-secret tenant', () => {
  /** Created row whose client id is the empty string an older create response echoed. */
  const first = { tenantId: 'TenantA', clientId: '' };
  /** Next tenant, with the same empty client id. */
  const second = { tenantId: 'TenantB', clientId: '' };
  expect(appendCreatedTenant(appendCreatedTenant([], first), second)).toEqual([first, second]);
});

test('creating the same tenant id again leaves the existing row in place', () => {
  /** Row already stored for this tenant id. */
  const existing = { tenantId: 'TenantA', clientId: 'first', partyId: 'party-a' };
  /** Repeat of that tenant id. The original row stays as it is. */
  const duplicate = { tenantId: 'TenantA', clientId: 'second', partyId: 'party-b' };
  /** Current list. A repeat must return this same array. */
  const listed = [existing];
  expect(appendCreatedTenant(listed, duplicate)).toBe(listed);
});
