// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import type { Context } from 'elysia';
import type { ResolveCaller } from '../auth/route-authorization.ts';
import { actionAuthorizationProblem, actionProblem } from './plugins/errors.ts';

/** Restricts contract actions to the AppProvider admin using the active authentication mode. */
export async function requireAdmin(
  resolveCaller: ResolveCaller,
  request: Request,
  cookie: Context['cookie'],
) {
  const caller = await resolveCaller(request, cookie.JSESSIONID.value, cookie['XSRF-TOKEN'].value);
  if (caller.kind !== 'party') throw actionAuthorizationProblem(caller);
  if (!caller.isAdmin) throw actionProblem(403, 'Forbidden');
}
