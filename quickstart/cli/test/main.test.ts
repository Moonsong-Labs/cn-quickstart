// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { runCli } from '../src/cli.ts';
import { scriptedIo } from './io.ts';
import { tempProject } from './project-fixture.ts';
import { fakeRunner } from './runner.ts';

describe('runCli', () => {
  test('no command prints help and exits 0', async () => {
    const io = scriptedIo([]);
    expect(await runCli([], io.io)).toBe(0);
    // Commander writes this help with { error: true }, so it follows usage text to stderr.
    expect(io.noted()).toContain('setup');
    expect(io.noted()).toContain('Configure auth, party hint, and test mode');
    expect(io.output()).toBe('');
  });

  test('--help lists the commands', async () => {
    const io = scriptedIo([]);
    expect(await runCli(['--help'], io.io)).toBe(0);
    for (const name of ['setup', 'doctor', 'console', 'shell', 'demo', 'versions', 'vendor']) {
      expect(io.output()).toContain(name);
    }
    expect(io.output()).toContain('Configure auth, party hint, and test mode');
  });

  test('--version prints the package version', async () => {
    const io = scriptedIo([]);
    expect(await runCli(['--version'], io.io)).toBe(0);
    expect(io.output()).toBe('0.1.0\n');
  });

  test('an unknown command exits 2', async () => {
    const io = scriptedIo([]);
    expect(await runCli(['nope'], io.io)).toBe(2);
    expect(io.noted()).toContain("unknown command 'nope'");
    expect(io.output()).toContain('setup');
  });

  test('clean --help explains each target', async () => {
    const io = scriptedIo([]);
    expect(await runCli(['clean', '--help'], io.io)).toBe(0);
    expect(io.output()).toContain('frontend/dist');
    expect(io.output()).toContain('shell and console');
    expect(io.output()).toContain('project network');
    expect(io.output()).toContain('Asks first unless --yes');
  });

  test.each([
    'open nope',
    'setup --auth-mode nope',
    'setup --test-mode nope',
    'setup --app-rewards nope',
  ])('an unknown choice exits 2: %s', async (line) => {
    const io = scriptedIo([]);
    expect(await runCli(line.split(' '), io.io)).toBe(2);
    expect(io.noted()).toContain('Allowed choices');
  });

  test('an unknown flag exits 2', async () => {
    const io = scriptedIo([]);
    expect(await runCli(['setup', '--nope'], io.io)).toBe(2);
  });

  test('piped answers are all read', async () => {
    const dir = await tempProject();
    const { stdout, stderr, status } = spawnSync(
      process.execPath,
      [fileURLToPath(new URL('../src/main.ts', import.meta.url)), 'setup', '--project', dir],
      {
        env: { ...process.env, USER: '', USERNAME: '' },
        input: 'n\nApp-User-1\nn\n',
        encoding: 'utf8',
        // spawnSync blocks the worker, so Vitest's own test timeout cannot stop a hung qs.
        timeout: 5_000,
      },
    );
    expect(stderr).toBe('');
    expect(status).toBe(0);
    expect(stdout).toContain('Wrote .env.local');
    expect(await readFile(join(dir, '.env.local'), 'utf8')).toBe(
      'AUTH_MODE=shared-secret\nPARTY_HINT=App-User-1\nTEST_MODE=off\n',
    );
  });

  test('piped answers end qs while the pipe stays open', async () => {
    const dir = await tempProject();
    /** qs on a stdin pipe that stays open. The abort signal stops a qs that waits for the pipe to close. */
    const qs = spawn(
      process.execPath,
      [fileURLToPath(new URL('../src/main.ts', import.meta.url)), 'setup', '--project', dir],
      {
        env: { ...process.env, USER: '', USERNAME: '' },
        stdio: ['pipe', 'ignore', 'ignore'],
        signal: AbortSignal.timeout(4_000),
      },
    );
    qs.stdin.write('n\nApp-User-1\nn\n');
    /** Exit code. `once` rejects with an AbortError when qs is still running at the timeout. */
    const [status] = await once(qs, 'exit');
    qs.stdin.destroy();
    expect(status).toBe(0);
  });

  test('shared flags before the command name reach setup', async () => {
    const dir = await tempProject();
    const io = scriptedIo([]);
    const code = await runCli(['--project', dir, '--dry-run', 'setup', '--yes'], io.io, {
      cwd: dir,
      env: { USER: 'erin' },
    });
    expect(code).toBe(0);
    expect(io.output()).toContain('AUTH_MODE=oauth2\nPARTY_HINT=quickstart-erin-1\nTEST_MODE=off');
    expect(io.output()).toContain('Dry run. .env.local was not written.');
    await expect(readFile(join(dir, '.env.local'), 'utf8')).rejects.toThrow();
  });

  test('compose forwards flags such as -f', async () => {
    const dir = await tempProject();
    await writeFile(join(dir, '.env.local'), 'PARTY_HINT=App-User-1\n');
    const io = scriptedIo([]);
    const fake = fakeRunner();
    const code = await runCli(['--dry-run', '--project', dir, 'compose', 'logs', '-f'], io.io, {
      cwd: dir,
      runner: fake.runner,
    });
    expect(code).toBe(0);
    expect(fake.calls.at(-1)?.cmd.slice(-2)).toEqual(['logs', '-f']);
  });

  test('compose config keeps headings off stdout', async () => {
    const dir = await tempProject();
    await writeFile(join(dir, '.env.local'), 'PARTY_HINT=App-User-1\n');
    const io = scriptedIo([]);
    const fake = fakeRunner();
    const code = await runCli(['compose', '--dry-run', '--project', dir, 'config'], io.io, {
      cwd: dir,
      runner: fake.runner,
    });
    expect(code).toBe(0);
    expect(io.output()).toBe('');
    expect(io.noted()).toContain('docker compose');
    expect(io.noted()).toContain('config');
    expect(fake.calls.at(-1)?.cmd.at(-1)).toBe('config');
  });

  test('setup --yes writes .env.local from --project', async () => {
    const dir = await tempProject();
    const io = scriptedIo([]);
    const code = await runCli(['setup', '--yes', '--project', dir], io.io, {
      cwd: dir,
      env: { USER: 'dana' },
    });
    expect(code).toBe(0);
    expect(await readFile(join(dir, '.env.local'), 'utf8')).toBe(
      'AUTH_MODE=oauth2\nPARTY_HINT=quickstart-dana-1\nTEST_MODE=off\n',
    );
  });

  test('logs --capture rejects -f and service names', async () => {
    const follow = scriptedIo([]);
    expect(await runCli(['logs', '--capture', '-f'], follow.io)).toBe(2);
    expect(follow.noted()).toContain('--capture cannot be combined');
    const named = scriptedIo([]);
    expect(await runCli(['logs', '--capture', 'backend-service'], named.io)).toBe(2);
    expect(named.noted()).toContain('--capture cannot be combined');
  });

  test('test integration passes arguments after -- to Playwright', async () => {
    const dir = await tempProject();
    const fake = fakeRunner([{ code: 0 }]);
    const io = scriptedIo([]);
    const code = await runCli(
      ['--project', dir, 'test', 'integration', '--', '--project', 'chromium'],
      io.io,
      { cwd: dir, runner: fake.runner },
    );
    expect(code).toBe(0);
    /** Playwright invocation. Earlier calls are the Docker probe and pnpm install. */
    const playwright = fake.calls.at(-1);
    expect(playwright?.cmd).toEqual([
      'pnpm',
      'exec',
      'playwright',
      'test',
      '--project',
      'chromium',
    ]);
    expect(playwright?.cwd).toBe(join(dir, 'integration-test'));
  });

  test('--dry-run on the root reaches a nested command', async () => {
    const dir = await tempProject('AUTH_MODE=oauth2\n');
    const fake = fakeRunner();
    const io = scriptedIo([]);
    const code = await runCli(['--dry-run', '--project', dir, 'demo', 'install-request'], io.io, {
      cwd: dir,
      runner: fake.runner,
    });
    expect(code).toBe(0);
    expect(fake.calls).toEqual([]);
    expect(io.noted()).toContain('docker compose');
    expect(io.noted()).toContain('container');
  });

  test('a --project after the command name wins over one before it', async () => {
    const before = await tempProject('AUTH_MODE=oauth2\n');
    const after = await tempProject('AUTH_MODE=oauth2\n');
    const fake = fakeRunner();
    const args = ['--project', before, 'status', '--project', after];
    const options = { cwd: before, env: {}, runner: fake.runner };
    expect(await runCli(args, scriptedIo([]).io, options)).toBe(0);
    expect(fake.calls.at(-1)?.cwd).toBe(after);
  });

  test('--dry-run does not spawn the commands it prints', async () => {
    const dir = await tempProject();
    const io = scriptedIo([]);
    /** A real run of the missing program exits 127. */
    const env = { DPM_PATH: 'qs-missing-binary-xyz' };
    expect(await runCli(['build', 'daml', '--dry-run', '--project', dir], io.io, { env })).toBe(0);
    expect(io.noted()).toContain('$ qs-missing-binary-xyz build --all');
  });
});
