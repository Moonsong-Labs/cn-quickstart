// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { Elysia } from 'elysia';
import type { Pool } from 'pg';
import type { ResolveCaller } from '../../auth/route-authorization';
import type { LedgerConnection } from '../../integrations/ledger/connect';
import { withdrawLicenseRenewalRequest } from '../../modules/licenses';
import {
  actionAuthorizationProblem,
  actionError,
  actionProblem,
  problemResponse,
} from '../plugins/errors';
import { commandIdQuery } from '../schemas';
import { contractActions } from './contract-actions';

const renewalRequestsPath = '/license-renewal-requests';
const withdrawRenewalOperation = {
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
    500: problemResponse('An internal server error occurred'),
  },
};

const renewalRequestActions = contractActions(renewalRequestsPath, {
  withdraw: withdrawRenewalOperation,
});

export const renewalRequests = renewalRequestActions.paths;

/** Mounts the provider-only withdrawal endpoint in either authentication mode. */
export function licenseRenewalRequestRoutes(
  pqs: Pool,
  ledger: LedgerConnection,
  provider: string,
  resolveCaller: ResolveCaller,
) {
  const notFound = 'Allocation request not found';
  return new Elysia({ name: 'license-renewal-requests' }).post(
    renewalRequestActions.route,
    async ({ params, query }) => {
      const { contractId } = renewalRequestActions.requireAction(params.contractAction);
      if (!contractId.trim()) throw actionProblem(400, 'Invalid contract ID');
      const result = await withdrawLicenseRenewalRequest(
        pqs,
        ledger,
        provider,
        contractId,
        query.commandId,
      );
      if (result === 'missing') throw actionProblem(404, notFound);
      return new Response(null, { status: 204 });
    },
    {
      detail: { hide: true },
      parse: 'none',
      query: commandIdQuery,
      async transform({ request, cookie, params, set }) {
        set.headers['cache-control'] = 'no-store';
        renewalRequestActions.requireAction(params.contractAction);
        const caller = await resolveCaller(
          request,
          cookie.JSESSIONID.value,
          cookie['XSRF-TOKEN'].value,
        );
        if (caller.kind !== 'party') throw actionAuthorizationProblem(caller);
        if (!caller.isAdmin) throw actionProblem(403, 'Forbidden');
      },
      error: (context) =>
        actionError(context, notFound, 'Withdrawing license renewal request failed'),
    },
  );
}
