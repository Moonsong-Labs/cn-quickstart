// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { Pool } from 'pg';
import { serve } from 'srvx';
import { createApp } from './app.ts';

const { PORT = '8080', REGISTRY_URL } = process.env;
if (!REGISTRY_URL) throw new Error('REGISTRY_URL is required');

// pg reads the connection from PGHOST, PGPORT, PGDATABASE, PGUSER and PGPASSWORD.
const pqs = new Pool({ connectionTimeoutMillis: 5_000, statement_timeout: 10_000 });
// Without a listener, a lost idle connection ends the process.
pqs.on('error', (error) => console.error('PQS connection failed:', error.message));

await serve({
  fetch: createApp(pqs, REGISTRY_URL).fetch,
  hostname: '0.0.0.0',
  port: Number(PORT),
}).ready();
