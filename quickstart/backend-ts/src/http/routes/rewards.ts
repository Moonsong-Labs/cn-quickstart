// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { Elysia, t } from 'elysia';
import { LedgerApiError } from '../../integrations/ledger/error.ts';
import { ScanError } from '../../integrations/scan/error.ts';
import { loadRewards, type RewardSources } from '../../modules/rewards/index.ts';
import { errorResponse, problemMediaType } from '../plugins/errors.ts';

/** Path of the App Provider's rewards. */
export const rewardsPath = '/rewards';

/** Runtime and API schema of one licensing transaction. */
const activityResponse = t.Object({
  updateId: t.String(),
  recordTime: t.String({ format: 'date-time' }),
  action: t.String(),
  submitter: t.Union([t.Literal('App Provider'), t.Literal('App User')]),
  role: t.Union([t.Literal('submitted'), t.Literal('confirmed'), t.Literal('observed')]),
  providerBytes: t.Integer(),
  totalBytes: t.Integer(),
  round: t.Optional(t.Integer()),
});

/** Runtime and API schema of one round. */
const roundResponse = t.Object({
  round: t.Integer(),
  status: t.Union([
    t.Literal('open'),
    t.Literal('closed'),
    t.Literal('coupon'),
    t.Literal('minted'),
    t.Literal('expired'),
  ]),
  providerBytes: t.Integer(),
  licensingBytes: t.Integer(),
  amountCc: t.Optional(t.String()),
  expiresAt: t.Optional(t.String({ format: 'date-time' })),
});

/** Runtime and API schema of `GET /rewards`. */
const rewardsResponse = t.Object({
  featured: t.Boolean(),
  trafficBased: t.Boolean(),
  roundSeconds: t.Integer(),
  windowMinutes: t.Integer(),
  mintedCc: t.String(),
  activity: t.Array(activityResponse),
  rounds: t.Array(roundResponse),
});

/**
 * Serves `GET /rewards` to the App Provider. Other users get 403, and a request without a session or bearer
 * gets 401. Without `sources`, because Scan is not configured, it answers 503. A Scan, ledger or PQS failure
 * is logged by name and answers 500. Names of updates are cached while they stay in the window.
 */
export function rewardRoutes(
  provider: string,
  sources: RewardSources | undefined,
  authorizeAppProvider: (
    request: Request,
    sessionId: unknown,
    csrfCookie: unknown,
  ) => 200 | 401 | 403 | Promise<200 | 401 | 403>,
) {
  /** The licensing step of each update already read in the window. `loadRewards` drops older ones. */
  const stepCache = new Map<string, string | null>();

  return new Elysia({ name: 'rewards' }).get(
    rewardsPath,
    async ({ request, cookie: { JSESSIONID, 'XSRF-TOKEN': csrf }, set, status }) => {
      set.headers['cache-control'] = 'no-store';
      /** 200 for the App Provider, otherwise the status to answer with. */
      const access = await authorizeAppProvider(request, JSESSIONID.value, csrf?.value);
      if (access !== 200) {
        set.headers['content-type'] = problemMediaType;
        return status(access, { message: access === 401 ? 'Unauthorized' : 'Forbidden' });
      }
      if (!sources) {
        set.headers['content-type'] = problemMediaType;
        return status(503, { message: 'Rewards need SCAN_URL to be set' });
      }
      try {
        return await loadRewards(sources, provider, stepCache);
      } catch (error) {
        console.error('Loading rewards failed', {
          errorName: error instanceof Error ? error.name : 'unknown error',
          ...(error instanceof ScanError && { message: error.message }),
          ...(error instanceof LedgerApiError && { updateId: error.updateId }),
        });
        set.headers['content-type'] = problemMediaType;
        return status(500, { message: 'Internal Server Error' });
      }
    },
    {
      response: {
        200: rewardsResponse,
        401: errorResponse,
        403: errorResponse,
        500: errorResponse,
        503: errorResponse,
      },
      detail: { operationId: 'getAppRewards', tags: ['Rewards'] },
    },
  );
}
