// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { Elysia } from 'elysia';
import type { Pool } from 'pg';
import type { ResolveCaller } from '../../auth/route-authorization.ts';
import type { LedgerConnection } from '../../integrations/ledger/connect.ts';
import { withdrawLicenseRenewalRequest } from '../../modules/licenses/index.ts';
import {
  actionAuthorizationProblem,
  actionError,
  actionProblem,
  commandOutcomeProblem,
  problemResponse,
} from '../plugins/errors.ts';
import { commandIdQuery } from '../schemas.ts';

const renewalRequestsPath = '/license-renewal-requests';
const withdrawSuffix = ':withdraw';
export const withdrawRenewalPath = `${renewalRequestsPath}/{contractId}${withdrawSuffix}`;

/** OpenAPI entry for withdrawal. The route is hidden because its path parameter includes the action. */
export const withdrawRenewalOperation = {
  operationId: 'withdrawLicenseRenewalRequest',
  tags: ['Licenses'],
  parameters: [
    { name: 'contractId', in: 'path', required: true, schema: { type: 'string' as const } },
    { name: 'commandId', in: 'query', required: true, schema: commandIdQuery.properties.commandId },
  ],
  responses: {
    204: { description: 'License renewal request withdrawn' },
    400: problemResponse('Invalid request'),
    401: problemResponse('Not authenticated'),
    403: problemResponse('Forbidden'),
    404: problemResponse('Allocation request not found'),
    409: problemResponse('Command already submitted'),
    500: problemResponse('An internal server error occurred'),
    504: problemResponse('Command outcome unknown'),
  },
};

/** Mounts the provider-only withdrawal endpoint in either authentication mode. */
export function licenseRenewalRequestRoutes(
  pqs: Pool,
  ledger: LedgerConnection,
  provider: string,
  resolveCaller: ResolveCaller,
) {
  const notFound = 'Allocation request not found';
  return new Elysia({ name: 'license-renewal-requests' }).post(
    `${renewalRequestsPath}/:contractAction`,
    async ({ params, query }) => {
      const contractId = params.contractAction.slice(0, -withdrawSuffix.length);
      if (!contractId.trim()) throw actionProblem(400, 'Invalid contract ID');
      const result = await withdrawLicenseRenewalRequest(
        pqs,
        ledger,
        provider,
        contractId,
        query.commandId,
      );
      if (result === 'missing') throw actionProblem(404, notFound);
      if (result === 'forbidden') throw actionProblem(403, 'Forbidden');
      return new Response(null, { status: 204 });
    },
    {
      detail: { hide: true },
      parse: 'none',
      query: commandIdQuery,
      async transform({ request, cookie, params, set }) {
        set.headers['cache-control'] = 'no-store';
        if (!params.contractAction.endsWith(withdrawSuffix)) throw actionProblem(404, 'Not found');
        const caller = await resolveCaller(
          request,
          cookie.JSESSIONID.value,
          cookie['XSRF-TOKEN'].value,
        );
        if (caller.kind !== 'party') throw actionAuthorizationProblem(caller);
        if (!caller.isAdmin) throw actionProblem(403, 'Forbidden');
      },
      error: (context) =>
        commandOutcomeProblem(context.error) ??
        actionError(context, notFound, 'Withdrawing license renewal request failed'),
    },
  );
}
