import { execFile, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { promisify } from 'node:util';
import { afterAll, expect, test } from 'vitest';
import { createApplication } from '../src/bootstrap.ts';
import { startServer } from '../test/fixtures/server.ts';

const TIMEOUT_MS = 10_000;
const execute = promisify(execFile);
const ledger = await startServer({
  fetch(request) {
    return new URL(request.url).pathname === '/v2/version'
      ? Response.json({ version: '3.5.2' })
      : Response.json({ user: { id: 'postgres-test-user', isDeactivated: false } });
  },
});
const env: NodeJS.ProcessEnv = {
  ...process.env,
  LEDGER_API_URL: ledger.url.href,
  LEDGER_API_USER_ID: 'postgres-test-user',
  APP_PROVIDER_BACKEND_USER_TOKEN: 'postgres-test-token',
  APP_PROVIDER_PARTY: 'postgres-test-party',
  AUTH_MODE: 'shared-secret',
  API_DOCS_ENABLED: 'false',
};

afterAll(async () => {
  await ledger.stop();
});

test('Rejects a reachable PostgreSQL database without the PQS schema', async () => {
  await expect(createApplication({ ...env, POSTGRES_DATABASE: 'postgres' })).rejects.toMatchObject({
    message: 'Failed to verify PQS database',
    cause: { code: '42883' },
  });
});

test('Exits on database authentication failure without exposing the password', async () => {
  const password = 'invalid-integration-password';
  try {
    await execute(process.execPath, ['src/server.ts'], {
      env: { ...env, POSTGRES_PASSWORD: password },
      timeout: TIMEOUT_MS,
    });
    throw new Error('Expected startup to fail');
  } catch (error) {
    expect(error).toMatchObject({ code: 1 });
    const output = error as { stdout: string; stderr: string };
    expect(output.stdout).not.toContain('Backend listening');
    expect(output.stdout).toContain('Failed to verify PQS database');
    expect(output.stdout + output.stderr).not.toContain(password);
  }
});

test(
  'Closes the pool when the HTTP port is already occupied',
  async () => {
    const occupied = createServer();
    await new Promise<void>((resolve) =>
      occupied.listen({ port: 0, host: '::', ipv6Only: false }, resolve),
    );
    const address = occupied.address();
    if (!address || typeof address === 'string') throw new Error('Missing test server port');
    try {
      await expect(
        execute(process.execPath, ['src/server.ts'], {
          env: { ...env, PORT: String(address.port) },
          timeout: TIMEOUT_MS,
        }),
      ).rejects.toMatchObject({ code: 1 });
    } finally {
      await new Promise<void>((resolve) => occupied.close(() => resolve()));
    }
  },
  TIMEOUT_MS + 1000,
);

test.each(['SIGTERM', 'SIGINT'] as const)(
  'Exits with code 0 on %s sent right after the readiness message',
  async (signal) => {
    const reservation = await startServer({ hostname: '0.0.0.0', fetch: () => new Response() });
    const port = reservation.port;
    await reservation.stop();
    // Pause at the readiness message to expose signals sent before handlers are registered.
    const script = `const write = process.stdout.write.bind(process.stdout);
      process.stdout.write = (...args) => {
        const written = write(...args);
        if (String(args[0]).includes('Backend listening'))
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
        return written;
      };
      await import('./src/server.ts');`;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...env, PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let started = false;
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolve, reject) => {
        child.once('error', reject);
        child.once('close', (code, signal) => resolve({ code, signal }));
      },
    );
    const timer = setTimeout(() => child.kill('SIGKILL'), TIMEOUT_MS);
    child.stdout.on('data', (data) => {
      stdout += data.toString();
      if (!started && stdout.includes('Backend listening')) {
        started = true;
        child.kill(signal);
      }
    });
    child.stderr.on('data', (data) => {
      stderr += data.toString();
    });
    try {
      expect(await exited).toEqual({ code: 0, signal: null });
      expect(started).toBe(true);
      expect(stdout).toContain(`Received ${signal}, shutting down`);
      expect(stderr).toBe('');
    } finally {
      clearTimeout(timer);
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
  },
  TIMEOUT_MS + 1000,
);
