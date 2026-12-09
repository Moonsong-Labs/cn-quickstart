// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { openAsBlob } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { Pool } from 'pg';
import { serve } from 'srvx';
import { createApp } from '../src/app.ts';
import { readApplicationConfig } from '../src/config/application.ts';
import { readPostgresConfig } from '../src/config/postgres.ts';
import { connectLedger } from '../src/integrations/ledger/connect.ts';

const FRONTEND_ROOT = '/frontend-dist';
const PORT = 8081;
const contentTypes: Record<string, string> = {
  '.css': 'text/css',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.svg': 'image/svg+xml',
};

/** Creates the test browser's authenticated app-user tenant before accepting traffic. */
async function registerAppUser(app: ReturnType<typeof createApp>) {
  const partyId = process.env.APP_USER_PARTY?.trim();
  if (!partyId) throw new Error('APP_USER_PARTY is required for the frontend integration gateway');

  const login = await app.fetch(
    new Request('http://localhost/login', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ username: 'app-provider' }),
    }),
  );
  if (login.status !== 302) throw new Error('Frontend integration gateway provider login failed');
  const cookie = login.headers.get('set-cookie')?.split(';', 1)[0];
  if (!cookie?.startsWith('JSESSIONID='))
    throw new Error('Frontend integration gateway provider session was not created');

  const registration = await app.fetch(
    new Request('http://localhost/admin/tenant-registrations', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId: 'AppUser', partyId, users: ['app-user'] }),
    }),
  );
  if (registration.status !== 201)
    throw new Error('Frontend integration gateway app-user registration failed');
}

/** Serves only files inside the mounted frontend build. */
async function frontendFile(pathname: string, method: string) {
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    return new Response('Not Found', { status: 404 });
  }

  const relativePath = decodedPath === '/' ? 'index.html' : decodedPath.slice(1);
  const filePath = resolve(FRONTEND_ROOT, relativePath);
  if (filePath !== FRONTEND_ROOT && !filePath.startsWith(`${FRONTEND_ROOT}${sep}`))
    return new Response('Not Found', { status: 404 });

  try {
    const type = contentTypes[extname(filePath)] ?? 'application/octet-stream';
    const file = await openAsBlob(filePath, { type });
    return new Response(method === 'HEAD' ? null : file, {
      headers: { 'content-type': type, 'content-length': String(file.size) },
    });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return new Response('Not Found', { status: 404 });
    }
    throw error;
  }
}

async function main() {
  const ledger = await connectLedger(process.env);
  const pqs = new Pool(readPostgresConfig());
  const application = readApplicationConfig({ ...process.env, AUTH_MODE: 'shared-secret' });
  const app = createApp({ ledger, application, pqs }, { port: PORT, apiDocsEnabled: false });

  let server: ReturnType<typeof serve>;
  try {
    await registerAppUser(app);
    server = serve({
      hostname: '0.0.0.0',
      port: PORT,
      silent: true,
      gracefulShutdown: false,
      maxRequestBodySize: 1024 * 1024,
      async fetch(request) {
        const url = new URL(request.url);
        if (url.pathname === '/health') return app.fetch(request);

        if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
          url.pathname = url.pathname.slice('/api'.length) || '/';
          return app.fetch(new Request(url, request));
        }

        if (url.pathname === '/login/shared-secret' && request.method === 'POST') {
          url.pathname = '/login';
          return app.fetch(new Request(url, request));
        }

        if (request.method !== 'GET' && request.method !== 'HEAD')
          return new Response('Not Found', { status: 404 });

        if (
          url.pathname === '/' ||
          url.pathname === '/favicon.svg' ||
          url.pathname.startsWith('/assets/')
        ) {
          return frontendFile(url.pathname, request.method);
        }

        return frontendFile('/index.html', request.method);
      },
    });
    await server.ready();
  } catch (error) {
    await pqs.end();
    throw error;
  }

  console.info(`Frontend integration gateway listening on port ${PORT}`);
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    try {
      await server.close(true);
    } finally {
      await pqs.end();
    }
  };
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
}

void main().catch((error: unknown) => {
  console.error('Frontend integration gateway failed to start');
  if (error instanceof Error) console.error(error.message);
  process.exitCode = 1;
});
