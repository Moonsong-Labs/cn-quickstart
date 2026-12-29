// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { node } from '@elysia/node';
import { Elysia } from 'elysia';
import { createLogger } from './logging/logger.ts';
import { type Database, findCurrentOffer } from './offer.ts';

const log = createLogger('app');

/**
 * Shares the provider's public data with the page. It has no access to the ledger, so it cannot act
 * as the provider.
 */
export function createApp(pqs: Database, registryUrl: string) {
  return new Elysia({ adapter: node() })
    .onError(({ code, error }) => {
      if (code === 'NOT_FOUND') return;
      const { message, stack } = error instanceof Error ? error : new Error(String(error));
      log.error(message, { stack_trace: stack });
    })
    .get('/health', async () => {
      await findCurrentOffer(pqs);
      return 'ok';
    })
    .get('/offer', async ({ set, status }) => {
      set.headers['cache-control'] = 'no-cache';
      const offer = await findCurrentOffer(pqs);
      return offer ? { registryUrl, ...offer } : status(404, 'The provider has no offer');
    });
}
