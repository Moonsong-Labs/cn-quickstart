// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { appendFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { logFileName, runCapture, saveLogs } from '../src/commands/capture.ts';
import { runLocalnet } from '../src/commands/localnet.ts';
import { runStart, runStop } from '../src/commands/stack.ts';
import type { CommandContext } from '../src/lib/context.ts';
import { readProject } from '../src/lib/project.ts';
import { scriptedIo } from './io.ts';
import { projectCleaner, tempProject } from './project-fixture.ts';
import { fakeRunner } from './runner.ts';

const cleaner = projectCleaner();

afterEach(() => cleaner.cleanup());

/** What `docker ps` prints for a running stack, with a container of another Compose project. */
const CONTAINERS = [
  'quickstart c1 canton',
  'quickstart n1 nginx',
  'other x1 database',
  'localnet s1 splice',
  '',
].join('\n');

/**
 * A checkout with a runner that answers `docker ps` with `containers`, prints one line per
 * `docker logs`.
 */
async function setup(opts: { containers?: string } = {}) {
  const dir = await tempProject(cleaner.dirs, 'AUTH_MODE=oauth2\nPARTY_HINT=App-User-1\n');
  const fake = fakeRunner();
  const io = scriptedIo([]);
  const capture = fake.runner.capture.bind(fake.runner);
  fake.runner.capture = async (cmd, options) => {
    const result = await capture(cmd, options);
    return cmd[1] === 'ps' ? { ...result, stdout: opts.containers ?? CONTAINERS } : result;
  };
  fake.runner.background = async (cmd, options) => {
    fake.calls.push({ cmd, cwd: options.cwd });
    await appendFile(options.output, `${cmd.slice(2).join(' ')}\n`);
    return { stop() {}, exited: Promise.resolve(0) };
  };
  const context: CommandContext = {
    io: io.io,
    env: {},
    cwd: dir,
    cliDir: dir,
    dryRun: false,
    project: dir,
    runner: fake.runner,
  };
  /** Contents of a file in `logs/`. */
  const log = (name: string) => readFile(join(dir, 'logs', name), 'utf8');
  return { context, dir, fake, io, log };
}

/** Puts `files` in `logs/`, as an earlier run would have. */
async function plantLogs(dir: string, files: string[]) {
  await mkdir(join(dir, 'logs'));
  for (const file of files) await writeFile(join(dir, 'logs', file), 'old');
}

test.each([
  ['canton', 'canton.clog'],
  ['splice', 'splice.clog'],
  ['backend-service', 'backend-service.clog'],
  ['pqs-app-provider', 'pqs-app-provider.clog'],
  ['splice-onboarding', 'splice-onboarding.log'],
  ['nginx', 'nginx.log'],
])('Writes the log of %s to %s', (name, file) => {
  expect(logFileName(name)).toBe(file);
});

describe('runCapture', () => {
  test("replaces the old logs with each container's, and keeps other files", async () => {
    const { context, dir, log } = await setup();
    await plantLogs(dir, ['removed-service.log', 'notes.txt']);
    expect(await runCapture(context)).toBe(0);
    expect((await readdir(join(dir, 'logs'))).sort()).toEqual([
      'canton.clog',
      'nginx.log',
      'notes.txt',
      'splice.clog',
    ]);
    expect(await log('canton.clog')).toBe('c1\n');
  });

  test('fails without containers and keeps the logs of the last stack', async () => {
    const { context, dir, log } = await setup({ containers: 'other x1 database\n' });
    await plantLogs(dir, ['canton.clog']);
    expect(await runCapture(context)).toBe(1);
    expect(await log('canton.clog')).toBe('old');
  });

  test('--dry-run writes nothing', async () => {
    const { context, dir, fake } = await setup();
    context.dryRun = true;
    expect(await runCapture(context)).toBe(0);
    expect(fake.calls).toEqual([]);
    expect(await readdir(dir)).not.toContain('logs');
  });
});

describe('automatic capture', () => {
  test('qs start saves the logs after the containers start', async () => {
    const { context, fake, log } = await setup();
    expect(await runStart(context, true)).toBe(0);
    expect(await log('canton.clog')).toBe('c1\n');
    const steps = fake.calls.map((call) => (call.cmd.includes('up') ? 'up' : call.cmd[1]));
    expect(steps.indexOf('logs')).toBeGreaterThan(steps.indexOf('up'));
  });

  test('qs start saves the logs of a failed start and still fails', async () => {
    const { context, fake, log } = await setup();
    fake.runner.run = () => Promise.resolve(1);
    expect(await runStart(context, true)).toBe(1);
    expect(await log('canton.clog')).toBe('c1\n');
  });

  test('qs stop saves the logs before the containers are removed', async () => {
    const { context, fake } = await setup();
    expect(await runStop(context)).toBe(0);
    const steps = fake.calls.map((call) => (call.cmd.includes('down') ? 'down' : call.cmd[1]));
    expect(steps.lastIndexOf('logs')).toBeLessThan(steps.indexOf('down'));
  });

  test.each(['stop', 'clean'] as const)(
    'qs localnet %s saves the logs before the containers are removed',
    async (action) => {
      const { context, fake, log } = await setup();
      expect(await runLocalnet(context, action)).toBe(0);
      expect(await log('splice.clog')).toBe('s1\n');
      const steps = fake.calls.map((call) => (call.cmd.includes('down') ? 'down' : call.cmd[1]));
      expect(steps.lastIndexOf('logs')).toBeLessThan(steps.indexOf('down'));
    },
  );

  test('a failure is reported and does not stop the command', async () => {
    const { context, fake, io } = await setup();
    fake.runner.background = () => Promise.reject(new Error('disk full'));
    expect(await runStop(context)).toBe(0);
    expect(io.noted()).toContain('Could not save the container logs: disk full');
  });

  test('--dry-run saves nothing', async () => {
    const { context, dir, fake } = await setup();
    context.dryRun = true;
    await saveLogs(context, readProject(dir, {}));
    expect(fake.calls).toEqual([]);
  });
});
