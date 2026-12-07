// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { afterEach, describe, expect, test } from 'bun:test';
import { execFileSync, type SpawnSyncReturns, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, constants, mkdtempSync, openSync, rmSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCli } from '../src/main.ts';
import { scriptedIo } from './io.ts';
import { projectCleaner, tempProject } from './project-fixture.ts';
import { fakeRunner } from './runner.ts';

/** Temp checkouts for this file. `afterEach` deletes every entry. */
const cleaner = projectCleaner();

/** Delete every temp checkout from this file, including ones a failed test left behind. */
afterEach(() => cleaner.cleanup());

/**
 * Run `main.ts` with fd 1 or fd 2 on a pipe that has no reader, as after `qs --help | head -1`.
 * Both pipes are FIFOs. The output FIFO loses its reader before the spawn, so the first write fails
 * with EPIPE every time. Stdin stays open and silent, like a terminal where nobody types.
 * The `timeout` kills a child that hangs, so the hang fails the test with status null.
 */
function runWithClosedPipe(
  fd: 1 | 2,
  args: string[],
  env: Record<string, string> = {},
): SpawnSyncReturns<string> {
  /** Holds the FIFOs. Removed after the child exits. */
  const dir = mkdtempSync(join(tmpdir(), 'qs-pipe-'));
  /** FIFO for `fd`. A real pipe, so the child opens it as a pipe stream, as in a shell pipeline. */
  const output = join(dir, 'out');
  /** FIFO for stdin. */
  const input = join(dir, 'in');
  execFileSync('mkfifo', [output, input]);
  /** Opened before the write end, because opening a write end blocks until the FIFO has a reader. */
  const outputReader = openSync(output, constants.O_RDONLY | constants.O_NONBLOCK);
  /** Write end the child gets as `fd`. */
  const outputWriter = openSync(output, constants.O_WRONLY);
  closeSync(outputReader);
  /** Read end the child gets as stdin. Opened before its write end, as for `outputReader`. */
  const inputReader = openSync(input, constants.O_RDONLY | constants.O_NONBLOCK);
  /** Held open until the child exits, so its stdin never reaches end of input. */
  const inputWriter = openSync(input, constants.O_WRONLY);
  try {
    return spawnSync(
      process.execPath,
      ['--no-env-file', fileURLToPath(new URL('../src/main.ts', import.meta.url)), ...args],
      {
        stdio: [inputReader, fd === 1 ? outputWriter : 'pipe', fd === 2 ? outputWriter : 'pipe'],
        env: { ...process.env, ...env },
        encoding: 'utf8',
        timeout: 4000,
      },
    );
  } finally {
    for (const open of [outputWriter, inputReader, inputWriter]) closeSync(open);
    rmSync(dir, { recursive: true, force: true });
  }
}

/** True when a process with `pid` exists. Signal 0 checks without sending anything. */
function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('runCli', () => {
  test('no command prints help and exits 0', async () => {
    const io = scriptedIo([]);
    expect(await runCli([], io.io)).toBe(0);
    // Commander writes this help with { error: true }, so it follows usage text to stderr.
    expect(io.noted()).toContain('setup');
    expect(io.noted()).toContain('Configure auth, party hint, and test mode');
    expect(io.output()).toBe('');
  });

  test('--help lists setup', async () => {
    const io = scriptedIo([]);
    expect(await runCli(['--help'], io.io)).toBe(0);
    expect(io.output()).toContain('setup');
    expect(io.output()).toContain('doctor');
    expect(io.output()).toContain('Configure auth, party hint, and test mode');
  });

  test('--version prints the package version', async () => {
    const io = scriptedIo([]);
    expect(await runCli(['--version'], io.io)).toBe(0);
    expect(io.output()).toBe('0.1.0\n');
  });

  test('a compiled qs prints its version with no package.json on disk', () => {
    /** Holds the binary. Its modules resolve against `/$bunfs`, so no `package.json` is near them. */
    const dir = mkdtempSync(join(tmpdir(), 'qs-binary-'));
    try {
      /** Output of `bun build --compile`. */
      const binary = join(dir, 'qs');
      execFileSync(
        process.execPath,
        [
          'build',
          '--compile',
          fileURLToPath(new URL('../src/main.ts', import.meta.url)),
          '--outfile',
          binary,
        ],
        { cwd: dir, stdio: 'ignore' },
      );
      const { status, stdout } = spawnSync(binary, ['--version'], { cwd: dir, encoding: 'utf8' });
      expect(stdout).toBe('0.1.0\n');
      expect(status).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('an unknown command exits 2', async () => {
    const io = scriptedIo([]);
    expect(await runCli(['nope'], io.io)).toBe(2);
    expect(io.noted()).toContain('Unknown command: nope');
    expect(io.output()).toContain('setup');
  });

  test('a setup flag without the setup command exits 2', async () => {
    const io = scriptedIo([]);
    expect(await runCli(['--auth-mode', 'oauth2'], io.io)).toBe(2);
    expect(io.noted()).toContain('--auth-mode is only valid with setup.');
    expect(io.output()).toBe('');
  });

  test('clean --help explains each target', async () => {
    const io = scriptedIo([]);
    expect(await runCli(['clean', '--help'], io.io)).toBe(0);
    expect(io.output()).toContain('frontend/dist');
    expect(io.output()).toContain('shell and console');
    expect(io.output()).toContain('project network');
    expect(io.output()).toContain('Asks first unless --yes');
  });

  test('an unknown UI name exits 2', async () => {
    const io = scriptedIo([]);
    expect(await runCli(['open', 'nope'], io.io)).toBe(2);
    expect(io.noted()).toContain('Allowed choices');
  });

  test('an unknown flag exits 2', async () => {
    const io = scriptedIo([]);
    expect(await runCli(['setup', '--nope'], io.io)).toBe(2);
  });

  test('setup --help does not write .env.local', async () => {
    const dir = await tempProject(cleaner.dirs);
    const io = scriptedIo([]);
    expect(await runCli(['setup', '--help', '--project', dir], io.io)).toBe(0);
    expect(io.output()).toContain('--auth-mode');
    await expect(readFile(join(dir, '.env.local'), 'utf8')).rejects.toThrow();
  });

  test('piped answers are all read', async () => {
    const dir = await tempProject(cleaner.dirs);
    const proc = Bun.spawn({
      cmd: [
        'bun',
        '--no-env-file',
        new URL('../src/main.ts', import.meta.url).pathname,
        'setup',
        '--project',
        dir,
      ],
      env: { ...process.env, USER: '', USERNAME: '' },
      stdin: new Blob(['n\nApp-User-1\nn\n']),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    expect(stderr).toBe('');
    expect(code).toBe(0);
    expect(stdout).toContain('Wrote .env.local');
    expect(await readFile(join(dir, '.env.local'), 'utf8')).toBe(
      'AUTH_MODE=shared-secret\nPARTY_HINT=App-User-1\nTEST_MODE=off',
    );
  });

  test('setup takes answers typed one at a time and exits while stdin stays open', async () => {
    const dir = await tempProject(cleaner.dirs);
    /** CLI whose stdin pipe is never closed, like a terminal where the user answers each question. */
    const child = spawn(
      process.execPath,
      [
        '--no-env-file',
        fileURLToPath(new URL('../src/main.ts', import.meta.url)),
        'setup',
        '--project',
        dir,
      ],
      {
        env: { ...process.env, USER: '', USERNAME: '', NO_COLOR: '1' },
        stdio: ['pipe', 'pipe', 'ignore'],
      },
    );
    /** Answers in question order. Each one goes out after its question, so stdin is idle between them. */
    const answers = ['n\n', 'App-User-1\n', 'n\n'];
    /** Count of answers written to stdin. */
    let sent = 0;
    /** Stdout so far. Each question starts with `? `. */
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (text: string) => {
      output += text;
      for (const answer of answers.slice(sent, output.split('? ').length - 1)) {
        child.stdin.write(answer);
        sent += 1;
      }
    });
    /** Stops a CLI that still waits on stdin, so the hang shows as a null status. */
    const timer = setTimeout(() => child.kill(), 3000);
    const [status] = await once(child, 'exit');
    clearTimeout(timer);
    child.stdin.end();
    expect(status).toBe(0);
  }, 10_000);

  test('shared flags before the command name reach setup', async () => {
    const dir = await tempProject(cleaner.dirs);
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
    const dir = await tempProject(cleaner.dirs);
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
    const dir = await tempProject(cleaner.dirs);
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
    const dir = await tempProject(cleaner.dirs);
    const io = scriptedIo([]);
    const code = await runCli(['setup', '--yes', '--project', dir], io.io, {
      cwd: dir,
      env: { USER: 'dana' },
    });
    expect(code).toBe(0);
    expect(await readFile(join(dir, '.env.local'), 'utf8')).toBe(
      'AUTH_MODE=oauth2\nPARTY_HINT=quickstart-dana-1\nTEST_MODE=off',
    );
  });

  test('--help lists console, shell, demo, versions, and vendor', async () => {
    const io = scriptedIo([]);
    expect(await runCli(['--help'], io.io)).toBe(0);
    expect(io.output()).toContain('console');
    expect(io.output()).toContain('shell');
    expect(io.output()).toContain('demo');
    expect(io.output()).toContain('versions');
    expect(io.output()).toContain('vendor');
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
    const dir = await tempProject(cleaner.dirs);
    const fake = fakeRunner([{ code: 0 }]);
    const io = scriptedIo([]);
    const code = await runCli(
      ['--project', dir, 'test', 'integration', '--', '--project', 'chromium'],
      io.io,
      { cwd: dir, runner: fake.runner },
    );
    expect(code).toBe(0);
    /** Playwright invocation. Earlier calls are the Docker probe, rm, and bun install. */
    const playwright = fake.calls.at(-1);
    expect(playwright?.cmd).toEqual(['bunx', 'playwright', 'test', '--project', 'chromium']);
    expect(playwright?.cwd).toBe(join(dir, 'integration-test'));
  });

  test('--dry-run on the root reaches a nested command', async () => {
    const dir = await tempProject(cleaner.dirs, 'AUTH_MODE=oauth2\n');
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
});

describe('closed pipes', () => {
  test('--help keeps status 0 when stdout has no reader', () => {
    const { status, stderr } = runWithClosedPipe(1, ['--help']);
    expect(stderr).toBe('');
    expect(status).toBe(0);
  });

  test('help on stderr keeps status 0 when stderr has no reader', () => {
    const { status, stdout } = runWithClosedPipe(2, []);
    expect(stdout).toBe('');
    expect(status).toBe(0);
  });

  test('a question with no reader on stdout stops with 141 instead of waiting', async () => {
    const dir = await tempProject(cleaner.dirs);
    const { status, stderr } = runWithClosedPipe(1, ['setup', '--project', dir]);
    expect(stderr).toBe('');
    expect(status).toBe(141);
  });

  test('logs --capture stops docker events and exits 141 when stdout has no reader', async () => {
    const dir = await tempProject(cleaner.dirs, 'PARTY_HINT=App-User-1\n');
    /** Directory put first on PATH, so `docker` is the fake below. */
    const bin = join(dir, 'bin');
    /** Where the fake `docker events` writes its PID. */
    const pidFile = join(dir, 'events.pid');
    /** Fake Docker CLI: one container start on the project network, then a quiet event stream. */
    const docker = [
      '#!/bin/sh',
      'case "$1" in',
      `  events) echo $$ > '${pidFile}'; echo 'c1 0 canton start'; exec sleep 30 ;;`,
      `  inspect) echo '{"quickstart_default":{}}' ;;`,
      'esac',
    ].join('\n');
    await mkdir(bin);
    await writeFile(join(bin, 'docker'), docker, { mode: 0o755 });
    const { status } = runWithClosedPipe(1, ['logs', '--capture', '--project', dir], {
      PATH: `${bin}:${process.env.PATH}`,
    });
    /** PID of the fake `docker events`, which qs must stop before it exits. */
    const pid = Number(await readFile(pidFile, 'utf8'));
    /** Checked before the cleanup below, which stops a fake that qs left running. */
    const leftRunning = isRunning(pid);
    if (leftRunning) process.kill(pid);
    expect(leftRunning).toBe(false);
    expect(status).toBe(141);
  });
});
