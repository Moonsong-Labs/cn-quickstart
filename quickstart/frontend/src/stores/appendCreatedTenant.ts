// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

/**
 * Appends a created registration, unless its tenant ID is already in the list. Two tenants can
 * share a client ID, so the client ID does not identify a registration.
 */
export function appendCreatedTenant<T extends { tenantId: string }>(
  registrations: T[],
  created: T,
): T[] {
  if (registrations.some((registration) => registration.tenantId === created.tenantId)) {
    return registrations;
  }
  return [...registrations, created];
}
