import { type ChildProcess, execFile } from 'node:child_process';
import { once } from 'node:events';
import { connect } from 'node:net';
import { createInterface } from 'node:readline';
import { text } from 'node:stream/consumers';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import { afterEach, expect, test, vi } from 'vitest';
import { createApplication } from '../src/bootstrap.ts';
import { runInTrace, startTrace } from '../src/logging/trace.ts';
import { login } from './fixtures/login.ts';
import { captureLogs } from './fixtures/logs.ts';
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

/** Serves a participant that accepts the backend user, unless `authenticate` answers in its place. */
function participant(
  authenticate: () => Response | Promise<Response> = () =>
    Response.json({ user: { id: 'backend-service', isDeactivated: false } }),
) {
  return serve((request) =>
    new URL(request.url).pathname === '/v2/version'
      ? Response.json({ version: '3.5.2' })
      : authenticate(),
  );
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
  for (const child of children.splice(0)) child.kill('SIGKILL');
  await Promise.all(servers.splice(0).map((server) => server.stop()));
});

test('Waits for the Ledger API and serves authenticated installations through the startup pool', async () => {
  const logs = captureLogs();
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

  const cookie = await login(app, 'app-provider');
  const get = (path: string) =>
    app.handle(new Request(`http://localhost${path}`, { headers: { cookie } }));
  expect(await (await get('/user')).json()).toMatchObject({ party: 'provider-party' });
  expect((await get('/app-installs')).status).toBe(200);
  expect(query.mock.contexts[1]).toBe(pqs);
  expect((await app.handle(new Request('http://localhost/health'))).status).toBe(200);
  expect(logs('WARN').map(({ message }) => message)).toContain(
    'TOKEN_REGISTRY_URL is not set, so license renewals will fail',
  );
  await pqs.end();
});

test('Logs a dropped database connection outside the trace of the request that opened it', async () => {
  const logs = captureLogs();
  vi.spyOn(Pool.prototype, 'query').mockResolvedValue({ rows: [] } as never);
  const { pqs } = await createApplication(environment(await participant()));
  runInTrace(startTrace(null, 'GET /licenses'), () => pqs.emit('error', new Error('terminated')));
  const [line] = logs('ERROR');
  expect(line).toMatchObject({ message: 'PQS database connection failed' });
  expect(line).not.toHaveProperty('trace-id');
  await pqs.end();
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

  await expect(createApplication(environment(await participant()))).rejects.toMatchObject({
    message: 'Failed to verify PQS database',
    cause: databaseError,
  });
  expect(query).toHaveBeenCalledTimes(1);
  expect(end).toHaveBeenCalledTimes(1);
});

test.each([
  [{ id: 'another-user' }, 'Authenticated Ledger API user does not match LEDGER_API_USER_ID'],
  [{ id: 'backend-service', isDeactivated: true }, 'Authenticated Ledger API user is deactivated'],
] as const)('Rejects an invalid service identity: %j', async (user, message) => {
  const server = await participant(() => Response.json({ user }));
  await expect(createApplication(environment(server))).rejects.toThrow(message);
});

test('Rejects a missing authenticated user', async () => {
  const server = await participant(() => Response.json({}));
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

/** Entry point with the PQS pool replaced, so no database is needed. */
const backendScript = `import { Pool } from 'pg';
  Pool.prototype.query = async () => ({ rows: [] });
  Pool.prototype.end = async () => {};
  await import(${JSON.stringify(new URL('../src/server.ts', import.meta.url).href)});`;

/** Starts `server.ts` against `server`. `exited` resolves with the exit status and all the output. */
async function startBackend(server: TestServer) {
  /** Free port, from a listener that stops before the backend starts. */
  const reservation = await startServer({ fetch: () => new Response() });
  const { port } = reservation;
  await reservation.stop();
  const exited = Promise.withResolvers<{ status: unknown; stdout: string; stderr: string }>();
  const child = execFile(
    process.execPath,
    ['--input-type=module', '-e', backendScript],
    { env: { ...process.env, ...environment(server), PORT: String(port) } },
    (error, stdout, stderr) =>
      exited.resolve({ status: error ? (error.code ?? error.signal) : 0, stdout, stderr }),
  );
  children.push(child);
  return { child, port, exited: exited.promise };
}

/** Starts a healthy backend. Resolves once it listens, with a reader that waits for later output lines. */
async function startListeningBackend() {
  const backend = await startBackend(await participant());
  if (!backend.child.stdout) throw new Error('Backend output is not piped');
  /** Backend output lines, read in order by `printed`. */
  const lines = createInterface({ input: backend.child.stdout })[Symbol.asyncIterator]();
  /** Reads backend output up to a line that contains `expected`; rejects if the output ends first. */
  async function printed(expected: string) {
    for (let line = await lines.next(); !line.done; line = await lines.next()) {
      if (line.value.includes(expected)) return;
    }
    throw new Error(`Backend output ended before "${expected}"`);
  }
  await printed('Backend listening');
  return { ...backend, printed };
}

test('The server exits unsuccessfully without logging credentials when startup fails', async () => {
  const server = await participant(() => Response.json({ message: TOKEN }, { status: 401 }));
  const { status, stdout, stderr } = await (await startBackend(server)).exited;

  expect(status).toBe(1);
  expect(stdout).not.toContain('Backend listening');
  expect(stdout).toContain('Failed to verify Ledger API identity');
  expect(stdout + stderr).not.toContain(TOKEN);
});

/** Exceeds the production startup budget to detect a timer left armed after successful startup. */
const HEALTHY_SERVER_LIFETIME_MS = 31_000;
/** Gives the backends time to exit after the healthy one reaches its lifetime. */
const WATCHDOG_TEST_TIMEOUT_MS = 40_000;

test(
  'Bounds stalled startup and clears the watchdog after successful startup',
  async () => {
    const stalled = await startBackend(await participant(() => new Promise(() => {})));
    const healthy = await startListeningBackend();
    await delay(HEALTHY_SERVER_LIFETIME_MS);
    healthy.child.kill('SIGTERM');

    const timedOut = await stalled.exited;
    expect(timedOut.status).toBe(1);
    expect(timedOut.stdout).toContain('Backend startup timed out');
    expect(timedOut.stdout).not.toContain('Backend listening');
    const stopped = await healthy.exited;
    expect(stopped.status).toBe(0);
    expect(stopped.stdout).toContain('Received SIGTERM');
    expect(stopped.stdout).not.toContain('Backend startup timed out');
    for (const { stdout, stderr } of [timedOut, stopped])
      expect(stdout + stderr).not.toContain(TOKEN);
  },
  WATCHDOG_TEST_TIMEOUT_MS,
);

test('The server rejects a request body above its limit', async () => {
  const { port } = await startListeningBackend();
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
    const { child, port, exited, printed } = await startListeningBackend();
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
    const { status } = await exited;
    clearTimeout(kill);
    expect(status).toBe(0);
  },
  DOCKER_STOP_TIMEOUT_MS + STARTUP_PROCESS_TIMEOUT_MS,
);
