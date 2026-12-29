// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { Pool } from 'pg';
import { serve } from 'srvx';
import { createApp } from './app.ts';
import { withRequestLog } from './http/plugins/logging.ts';
import { createLogger } from './logging/logger.ts';

const log = createLogger('server');

const { PORT = '8080', REGISTRY_URL } = process.env;
if (!REGISTRY_URL) throw new Error('REGISTRY_URL is required');

// pg reads the connection from PGHOST, PGPORT, PGDATABASE, PGUSER and PGPASSWORD.
const pqs = new Pool({ connectionTimeoutMillis: 5_000, statement_timeout: 10_000 });
// Without a listener, a lost idle connection ends the process.
pqs.on('error', (error) => log.error(`PQS connection failed: ${error.message}`));

const app = createApp(pqs, REGISTRY_URL);
await serve({
  fetch: withRequestLog((request) => app.fetch(request)),
  hostname: '0.0.0.0',
  port: Number(PORT),
  silent: true,
}).ready();
log.info(`Backend listening on port ${PORT}`);
