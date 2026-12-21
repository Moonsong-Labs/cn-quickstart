// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates.
// SPDX-License-Identifier: 0BSD

/** Appends a created registration unless that tenantId is already present. clientId is not an identity. */
export function appendCreatedTenant<T extends { tenantId?: string | null }>(
  registrations: T[],
  created: T,
): T[] {
  if (registrations.some((registration) => registration.tenantId === created.tenantId)) {
    return registrations;
  }
  return [...registrations, created];
}
