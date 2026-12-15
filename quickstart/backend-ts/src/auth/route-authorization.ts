// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

/** Distinguishes missing or invalid credentials (401) from denied access (403). */
export type AuthorizationFailure = { kind: 'unauthenticated' } | { kind: 'forbidden' };

/** Identifies the caller's party and AppProvider admin status or explains why access was denied. */
type AuthorizationResult =
  | { kind: 'party'; party: string; isAdmin: boolean }
  | AuthorizationFailure;

/** Resolves the caller's party and AppProvider admin status for this request. */
export type ResolveCaller = (
  request: Request,
  sessionId: unknown,
  csrfCookie?: unknown,
) => AuthorizationResult | Promise<AuthorizationResult>;
