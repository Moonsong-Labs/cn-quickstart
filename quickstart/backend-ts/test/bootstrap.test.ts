import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { connect } from 'node:net';
import { createInterface } from 'node:readline';
import { text } from 'node:stream/consumers';
import { Pool } from 'pg';
import { afterEach, expect, test, vi } from 'vitest';
import { createApplication } from '../src/bootstrap.ts';
import { startServer, type TestServer } from './fixtures/server.ts';

const STARTUP_PROCESS_TIMEOUT_MS = 5_000;
const TOKEN = 'startup-test-secret';
const servers: TestServer[] = [];
/** Backend processes that `startBackend` started, killed after each test. */
const children: ChildProcess[] = [];

// The SDK and bootstrap are real; only the participant HTTP endpoint is simulated.
async function serve(fetch: (request: Request) => Response | Promise<Response>) {
  const server = await startServer({ fetch });
  servers.push(server);
  return server;
}

function environment(server: TestServer): NodeJS.ProcessEnv {
  return {
    PORT: '8081',
    API_DOCS_ENABLED: 'false',
    AUTH_MODE: 'shared-secret',
    APP_PROVIDER_PARTY: 'provider-party',
    LEDGER_API_URL: server.url.href,
    LEDGER_API_ALLOW_HTTP: 'true',
    LEDGER_API_USER_ID: 'backend-service',
    APP_PROVIDER_BACKEND_USER_TOKEN: TOKEN,
    POSTGRES_HOST: 'localhost',
    POSTGRES_DATABASE: 'pqs-app-provider',
    POSTGRES_USERNAME: 'cnadmin',
    POSTGRES_PASSWORD: 'pqs-test-password',
  };
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const child of children.splice(0)) child.kill('SIGKILL');
  await Promise.all(servers.splice(0).map((server) => server.stop()));
});

test('Waits for the Ledger API and serves authenticated installations through the startup pool', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const query = vi.spyOn(Pool.prototype, 'query').mockResolvedValue({
    rows: [],
  } as never);
  const requested = Promise.withResolvers<void>();
  const identity = Promise.withResolvers<void>();
  const requests: { path: string; authorization: string | null }[] = [];
  const server = await serve(async (request) => {
    requests.push({
      path: new URL(request.url).pathname,
      authorization: request.headers.get('authorization'),
    });
    if (new URL(request.url).pathname === '/v2/version') return Response.json({ version: '3.5.2' });
    requested.resolve();
    await identity.promise;
    return Response.json({ user: { id: 'backend-service', isDeactivated: false } });
  });
  let initialized = false;
  const startup = createApplication(environment(server)).then((result) => {
    initialized = true;
    return result;
  });

  await requested.promise;
  expect(initialized).toBe(false);
  identity.resolve();
  const { app, config, pqs } = await startup;

  expect(requests).toEqual([
    { path: '/v2/version', authorization: `Bearer ${TOKEN}` },
    { path: '/v2/authenticated-user', authorization: `Bearer ${TOKEN}` },
  ]);
  expect(config).toEqual({ port: 8081, apiDocsEnabled: false });
  expect(query).toHaveBeenCalledTimes(1);

  const login = await app.handle(
    new Request('http://localhost/login', {
      method: 'POST',
      body: new URLSearchParams({ username: 'app-provider' }),
    }),
  );
  const cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
  const get = (path: string) =>
    app.handle(new Request(`http://localhost${path}`, { headers: { cookie } }));
  expect(await (await get('/user')).json()).toMatchObject({ party: 'provider-party' });
  expect((await get('/app-installs')).status).toBe(200);
  expect(query.mock.contexts[1]).toBe(pqs);
  expect((await app.handle(new Request('http://localhost/health'))).status).toBe(200);
  expect(warn).toHaveBeenCalledWith('TOKEN_REGISTRY_URL is not set, so license renewals will fail');
  await pqs.end();
  query.mockRestore();
});

test('Rejects invalid startup settings before contacting the Ledger API', async () => {
  let requests = 0;
  const server = await serve(() => {
    requests += 1;
    return Response.json({ version: '3.5.2' });
  });
  for (const [overrides, message] of [
    [{ PORT: '0' }, 'PORT must be an integer'],
    [{ APP_PROVIDER_PARTY: undefined }, 'APP_PROVIDER_PARTY is required'],
    [{ POSTGRES_HOST: undefined }, 'POSTGRES_HOST is required'],
    [
      { TOKEN_REGISTRY_URL: 'ftp://example.test' },
      'TOKEN_REGISTRY_URL must be an absolute HTTP or HTTPS URL',
    ],
    [{ LEDGER_API_URL: undefined }, 'LEDGER_API_URL is required'],
    [{ APP_PROVIDER_BACKEND_USER_TOKEN: undefined }, 'APP_PROVIDER_BACKEND_USER_TOKEN is required'],
  ] as const) {
    await expect(createApplication({ ...environment(server), ...overrides })).rejects.toThrow(
      message,
    );
  }
  expect(requests).toBe(0);
});

test('Closes the PQS pool when its startup connectivity check fails', async () => {
  const databaseError = new Error('database failure containing credentials');
  const query = vi.spyOn(Pool.prototype, 'query').mockRejectedValue(databaseError as never);
  const end = vi.spyOn(Pool.prototype, 'end').mockResolvedValue(undefined as never);
  const server = await serve((request) =>
    new URL(request.url).pathname === '/v2/version'
      ? Response.json({ version: '3.5.2' })
      : Response.json({ user: { id: 'backend-service', isDeactivated: false } }),
  );

  await expect(createApplication(environment(server))).rejects.toMatchObject({
    message: 'Failed to verify PQS database',
    cause: databaseError,
  });
  expect(query).toHaveBeenCalledTimes(1);
  expect(end).toHaveBeenCalledTimes(1);
  query.mockRestore();
  end.mockRestore();
});

test('Rejects startup when the participant rejects authentication', async () => {
  const server = await serve((request) =>
    new URL(request.url).pathname === '/v2/version'
      ? Response.json({ version: '3.5.2' })
      : Response.json({ message: 'Unauthorized' }, { status: 401 }),
  );
  await expect(createApplication(environment(server))).rejects.toMatchObject({
    name: 'LedgerApiError',
    message: 'Failed to verify Ledger API identity',
  });
});

test.each([
  [{ id: 'another-user' }, 'Authenticated Ledger API user does not match LEDGER_API_USER_ID'],
  [{ id: 'backend-service', isDeactivated: true }, 'Authenticated Ledger API user is deactivated'],
] as const)('Rejects an invalid service identity: %j', async (user, message) => {
  const server = await serve((request) =>
    new URL(request.url).pathname === '/v2/version'
      ? Response.json({ version: '3.5.2' })
      : Response.json({ user }),
  );
  await expect(createApplication(environment(server))).rejects.toThrow(message);
});

test.each([{}, { user: null }])('Rejects a missing authenticated user: %j', async (response) => {
  /** Returns a successful HTTP response without an authenticated user. */
  const server = await serve((request) =>
    new URL(request.url).pathname === '/v2/version'
      ? Response.json({ version: '3.5.2' })
      : Response.json(response),
  );
  await expect(createApplication(environment(server))).rejects.toThrow(
    'Ledger API response is missing the authenticated user',
  );
});

test('Rejects startup when the Ledger API is unreachable', async () => {
  const server = await serve(() => Response.json({ version: '3.5.2' }));
  const env = environment(server);
  await server.stop();
  await expect(createApplication(env)).rejects.toThrow('Failed to initialize Ledger API client');
});

test('The server exits unsuccessfully without logging credentials when startup fails', async () => {
  const server = await serve((request) =>
    new URL(request.url).pathname === '/v2/version'
      ? Response.json({ version: '3.5.2' })
      : Response.json({ message: TOKEN }, { status: 401 }),
  );
  const result = await new Promise<{
    code: string | number | null;
    stderr: string;
    stdout: string;
  }>((resolve) => {
    execFile(
      process.execPath,
      [new URL('../src/server.ts', import.meta.url).pathname],
      { env: { ...process.env, ...environment(server) }, timeout: STARTUP_PROCESS_TIMEOUT_MS },
      (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }),
    );
  });

  expect(result.code).toBe(1);
  expect(result.stdout).not.toContain('Backend listening');
  expect(result.stderr).toContain('Failed to verify Ledger API identity');
  expect(result.stdout + result.stderr).not.toContain(TOKEN);
});

/** Exceeds the production startup budget to detect a timer left armed after successful startup. */
const HEALTHY_SERVER_LIFETIME_MS = 31_000;
/** Bounds each subprocess independently if the startup watchdog fails. */
const WATCHDOG_PROCESS_TIMEOUT_MS = 35_000;
/** Gives subprocess cleanup time beyond their individual deadlines. */
const WATCHDOG_TEST_TIMEOUT_MS = 40_000;

test(
  'Bounds stalled startup and clears the watchdog after successful startup',
  async () => {
    await Promise.all(
      ['/v2/version', '/v2/authenticated-user', null].map(async (stalledPath) => {
        /** Releases simulated stalled responses during cleanup. */
        const release = Promise.withResolvers<void>();
        /** Simulates a participant that stalls at the selected startup request. */
        const server = await serve(async (request) => {
          if (new URL(request.url).pathname === stalledPath) await release.promise;
          return new URL(request.url).pathname === '/v2/version'
            ? Response.json({ version: '3.5.2' })
            : Response.json({ user: { id: 'backend-service', isDeactivated: false } });
        });
        /** Reserves an available port long enough to discover it for the child listener. */
        const reservation = await startServer({ fetch: () => new Response() });
        /** Uses a distinct listener port for each concurrently running server. */
        const port = reservation.port;
        await reservation.stop();
        /** Runs the actual entry point; successful startup must survive beyond its watchdog deadline. */
        const script = `import { Pool } from 'pg';
      Pool.prototype.query = async () => ({ rows: [] });
      Pool.prototype.end = async () => {};
      await import(${JSON.stringify(new URL('../src/server.ts', import.meta.url).href)});
      setTimeout(() => process.kill(process.pid, 'SIGTERM'), ${HEALTHY_SERVER_LIFETIME_MS}).unref();`;
        try {
          /** Captures exit status and output; the process deadline catches leaked pending requests. */
          const result = await new Promise<{
            code: string | number | null;
            stdout: string;
            stderr: string;
          }>((resolve) => {
            execFile(
              process.execPath,
              ['--input-type=module', '-e', script],
              {
                env: { ...process.env, ...environment(server), PORT: String(port) },
                timeout: WATCHDOG_PROCESS_TIMEOUT_MS,
                killSignal: 'SIGKILL',
              },
              (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }),
            );
          });
          expect(result.code).toBe(stalledPath ? 1 : 0);
          if (stalledPath) {
            expect(result.stderr).toContain('Backend startup timed out');
            expect(result.stdout).not.toContain('Backend listening');
          } else {
            expect(result.stdout).toContain('Backend listening');
            expect(result.stdout).toContain('Received SIGTERM');
            expect(result.stderr).not.toContain('Backend startup timed out');
          }
          expect(result.stdout + result.stderr).not.toContain(TOKEN);
        } finally {
          release.resolve();
        }
      }),
    );
  },
  WATCHDOG_TEST_TIMEOUT_MS,
);

/**
 * Starts `server.ts` against a participant that accepts it, with PQS queries stubbed out.
 * Resolves once the backend listens, with a reader that waits for later output lines.
 */
async function startBackend() {
  const participant = await serve((request) =>
    new URL(request.url).pathname === '/v2/version'
      ? Response.json({ version: '3.5.2' })
      : Response.json({ user: { id: 'backend-service', isDeactivated: false } }),
  );
  /** Free port, from a listener that stops before the backend starts. */
  const reservation = await startServer({ fetch: () => new Response() });
  const port = reservation.port;
  await reservation.stop();
  /** Entry point with the PQS pool replaced, so no database is needed. */
  const script = `import { Pool } from 'pg';
    Pool.prototype.query = async () => ({ rows: [] });
    Pool.prototype.end = async () => {};
    await import(${JSON.stringify(new URL('../src/server.ts', import.meta.url).href)});`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, ...environment(participant), PORT: String(port) },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  children.push(child);
  /** Exit code and signal of the backend. */
  const exited = once(child, 'exit');
  /** Backend output lines, read in order by `printed`. */
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  /** Reads backend output up to a line that contains `expected`; rejects if the output ends first. */
  async function printed(expected: string) {
    for (let line = await lines.next(); !line.done; line = await lines.next()) {
      if (line.value.includes(expected)) return;
    }
    throw new Error(`Backend output ended before "${expected}"`);
  }
  await printed('Backend listening');
  return { child, port, exited, printed };
}

test('The server rejects a request body above its limit', async () => {
  const { port } = await startBackend();
  const response = await fetch(`http://127.0.0.1:${port}/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: `username=${'a'.repeat(2 * 1024 * 1024)}`,
    redirect: 'manual',
  });
  expect(response.status).toBe(400);
});

/** The `docker stop` default time from SIGTERM to SIGKILL. */
const DOCKER_STOP_TIMEOUT_MS = 10_000;

test(
  'Finishes an in-flight request on SIGTERM and exits before docker stop sends SIGKILL',
  async () => {
    const { child, port, exited, printed } = await startBackend();
    // Like a browser's speculative connection, this one never sends a request.
    const silent = connect(port, '127.0.0.1');
    await once(silent, 'connect');
    const upload = connect(port, '127.0.0.1');
    await once(upload, 'connect');
    const response = text(upload);
    const form = 'username=nobody';
    upload.write(
      'POST /login HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n' +
        `Content-Type: application/x-www-form-urlencoded\r\nContent-Length: ${form.length}\r\n\r\n`,
    );
    // The backend accepts in order, so an answered later request shows it holds both connections.
    await (await fetch(`http://127.0.0.1:${port}/health`)).text();

    child.kill('SIGTERM');
    const kill = setTimeout(() => child.kill('SIGKILL'), DOCKER_STOP_TIMEOUT_MS);
    await printed('Received SIGTERM, shutting down');
    upload.write(form);
    expect(await response).toMatch(/^HTTP\/1\.1 302 /);
    const status = await exited;
    clearTimeout(kill);
    expect(status).toEqual([0, null]);
  },
  DOCKER_STOP_TIMEOUT_MS + STARTUP_PROCESS_TIMEOUT_MS,
);
