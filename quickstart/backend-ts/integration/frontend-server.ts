// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { resolve, sep } from 'node:path';
import { Pool } from 'pg';
import { createApp } from '../src/app';
import { readApplicationConfig } from '../src/config/application';
import { readPostgresConfig } from '../src/config/postgres';
import { connectLedger } from '../src/integrations/ledger/connect';

const FRONTEND_ROOT = '/frontend-dist';
const PORT = 8081;

/** Creates the test browser's authenticated app-user tenant before accepting traffic. */
async function registerAppUser(app: ReturnType<typeof createApp>) {
  const partyId = process.env.APP_USER_PARTY?.trim();
  if (!partyId) throw new Error('APP_USER_PARTY is required for the frontend integration gateway');

  const login = await app.handle(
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

  const registration = await app.handle(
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
async function frontendFile(pathname: string) {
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

  const file = Bun.file(filePath);
  if (!(await file.exists())) return new Response('Not Found', { status: 404 });
  return new Response(file);
}

async function main() {
  const ledger = await connectLedger(process.env);
  const pqs = new Pool(readPostgresConfig());
  const application = readApplicationConfig({ ...process.env, AUTH_MODE: 'shared-secret' });
  const app = createApp({ ledger, application, pqs }, { port: PORT, apiDocsEnabled: false });

  try {
    await registerAppUser(app);
  } catch (error) {
    await pqs.end();
    throw error;
  }

  const server = Bun.serve({
    hostname: '0.0.0.0',
    port: PORT,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === '/health') return app.handle(request);

      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
        url.pathname = url.pathname.slice('/api'.length) || '/';
        return app.handle(new Request(url.toString(), request));
      }

      if (url.pathname === '/login/shared-secret' && request.method === 'POST') {
        url.pathname = '/login';
        return app.handle(new Request(url.toString(), request));
      }

      if (request.method !== 'GET' && request.method !== 'HEAD')
        return new Response('Not Found', { status: 404 });

      if (
        url.pathname === '/' ||
        url.pathname === '/favicon.svg' ||
        url.pathname.startsWith('/assets/')
      ) {
        return frontendFile(url.pathname);
      }

      return frontendFile('/index.html');
    },
  });

  console.info(`Frontend integration gateway listening on port ${server.port}`);
  const shutdown = async () => {
    await server.stop();
    await pqs.end();
  };
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
}

void main().catch((error: unknown) => {
  console.error('Frontend integration gateway failed to start');
  if (error instanceof Error) console.error(error.message);
  process.exitCode = 1;
});
