// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

export type AuthorizationFailure = { kind: 'unauthenticated' } | { kind: 'forbidden' };

type AuthorizationResult =
  | { kind: 'party'; party: string; isAdmin: boolean }
  | AuthorizationFailure;

/** Resolves the caller's party and AppProvider admin status for this request. */
export type ResolveCaller = (
  request: Request,
  sessionId: unknown,
  csrfCookie?: unknown,
) => AuthorizationResult | Promise<AuthorizationResult>;
