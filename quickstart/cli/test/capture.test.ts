// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { appendFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import {
  logFileName,
  parseEvent,
  runCapture,
  runOpenLogs,
  saveLogs,
} from '../src/commands/capture.ts';
import { runLocalnet } from '../src/commands/localnet.ts';
import { runClean, runStart, runStop } from '../src/commands/stack.ts';
import type { CommandContext } from '../src/lib/context.ts';
import { readProject } from '../src/lib/project.ts';
import { scriptedIo } from './io.ts';
import { projectCleaner, tempProject } from './project-fixture.ts';
import { fakeRunner } from './runner.ts';

const cleaner = projectCleaner();

afterEach(() => cleaner.cleanup());

/** What `docker ps` prints for a running stack, with a container of another Compose project. */
const CONTAINERS = [
  'quickstart c1 canton running',
  'quickstart n1 nginx running',
  'other x1 database running',
  'localnet s1 splice running',
  '',
].join('\n');

/** Docker's clock when `qs logs --open` lists the containers. */
const DOCKER_TIME = '2026-01-01T12:00:00.000000000Z';

/**
 * A checkout with a runner that answers `docker ps` with `containers`, prints one line per
 * `docker logs`, and streams `events`. `lnav` is the version installed, or null for none.
 */
async function setup(opts: { containers?: string; events?: string[]; lnav?: null | string } = {}) {
  const { lnav = '0.14.1' } = opts;
  const dir = await tempProject(cleaner.dirs, 'AUTH_MODE=oauth2\nPARTY_HINT=App-User-1\n');
  const fake = fakeRunner([], opts.events ?? []);
  const io = scriptedIo([]);
  const capture = fake.runner.capture.bind(fake.runner);
  fake.runner.capture = async (cmd, options) => {
    const result = await capture(cmd, options);
    if (cmd[0] === 'lnav') {
      return lnav === null ? { ...result, code: 127 } : { ...result, stdout: `lnav ${lnav}\n` };
    }
    if (cmd.includes('{{.SystemTime}}')) return { ...result, stdout: `${DOCKER_TIME}\n` };
    return cmd[1] === 'ps' ? { ...result, stdout: opts.containers ?? CONTAINERS } : result;
  };
  /** Files whose follower was stopped, in order. */
  const stopped: string[] = [];
  fake.runner.background = async (cmd, options) => {
    fake.calls.push({ cmd, cwd: options.cwd });
    await appendFile(options.output, `${cmd.slice(2).join(' ')}\n`);
    return { stop: () => stopped.push(cmd.at(-1) ?? ''), exited: Promise.resolve(0) };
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
  return { context, dir, fake, io, log, stopped };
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

describe('parseEvent', () => {
  test('gives the time in the form docker logs --since takes', () => {
    expect(parseEvent('quickstart c1 canton 1700000000123456789 die', ['quickstart'])).toEqual({
      id: 'c1',
      name: 'canton',
      time: '1700000000.123456789',
      action: 'die',
    });
  });

  test.each(['other c1 canton 1700000000123456789 die', 'c1 canton'])('ignores %j', (line) => {
    expect(parseEvent(line, ['quickstart'])).toBeUndefined();
  });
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

  test('names the containers whose log could not be copied, and fails', async () => {
    const { context, fake, io } = await setup();
    const background = fake.runner.background;
    fake.runner.background = async (cmd, options) => ({
      ...(await background(cmd, options)),
      exited: Promise.resolve(cmd.at(-1) === 'n1' ? 1 : 0),
    });
    expect(await runCapture(context)).toBe(1);
    expect(io.noted()).toContain('Could not copy the logs of nginx.');
    expect(io.noted()).toContain('Saved 2 container logs');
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

  test('qs clean docker saves the logs before the console container is removed', async () => {
    const { context, fake } = await setup();
    expect(await runClean(context, 'docker', false)).toBe(0);
    const steps = fake.calls.map((call) => call.cmd[1]);
    expect(steps.lastIndexOf('logs')).toBeLessThan(steps.indexOf('rm'));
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

describe('runOpenLogs', () => {
  test('follows every container while lnav is open, then stops', async () => {
    const { context, dir, fake, log, stopped } = await setup();
    await plantLogs(dir, ['canton.clog']);
    expect(await runOpenLogs(context)).toBe(0);
    const lnav = fake.calls.at(-1);
    expect(lnav?.cmd.slice(0, 5)).toEqual(['lnav', '-I', 'config/lnav', '-c', '|qs-view']);
    expect(lnav?.cmd.at(-1)).toBe('logs');
    expect(lnav?.env).toMatchObject({ TZ: 'UTC' });
    expect(await log('canton.clog')).toBe('-f c1\n');
    expect(stopped).toEqual(['c1', 'n1', 's1']);
  });

  test('continues a restarted container where it stopped, and a new one from its start', async () => {
    const { context, log, stopped } = await setup({
      events: [
        'quickstart n1 nginx 1700000000000000001 die',
        'quickstart n1 nginx 1700000001000000000 start',
        'quickstart c2 canton 1700000002000000000 start',
        'other x1 database 1700000003000000000 start',
      ],
    });
    expect(await runOpenLogs(context)).toBe(0);
    expect(await log('nginx.log')).toBe('-f n1\n-f --since 1700000000.000000001 n1\n');
    expect(await log('canton.clog')).toBe('-f c1\n-f c2\n');
    expect(stopped.sort()).toEqual(['c1', 'c2', 'n1', 'n1', 's1']);
  });

  test('continues a container that was stopped at first without repeating its log', async () => {
    const { context, log } = await setup({
      containers: 'quickstart n1 nginx exited\n',
      events: ['quickstart n1 nginx 1767268801000000000 start'],
    });
    expect(await runOpenLogs(context)).toBe(0);
    expect(await log('nginx.log')).toBe(`-f n1\n-f --since ${DOCKER_TIME} n1\n`);
  });

  test('reads the events since the containers were listed, and skips those it already follows', async () => {
    const { context, fake, log } = await setup({
      events: ['quickstart c1 canton 1767268800000000001 start'],
    });
    expect(await runOpenLogs(context)).toBe(0);
    const events = fake.calls.find((call) => call.cmd[1] === 'events');
    expect(events?.cmd.slice(2, 4)).toEqual(['--since', DOCKER_TIME]);
    // Events carry full IDs, and `docker ps` shortens them by default.
    expect(fake.calls.find((call) => call.cmd[1] === 'ps')?.cmd).toContain('--no-trunc');
    expect(await log('canton.clog')).toBe('-f c1\n');
  });

  test('stops the containers it follows when another cannot be followed', async () => {
    const { context, fake, stopped } = await setup();
    const background = fake.runner.background;
    fake.runner.background = (cmd, options) =>
      cmd.at(-1) === 'c1' ? Promise.reject(new Error('disk full')) : background(cmd, options);
    await expect(runOpenLogs(context)).rejects.toThrow('disk full');
    expect(stopped).toEqual(['n1', 's1']);
  });

  test('warns when Docker stops reporting containers while lnav is open', async () => {
    const { context, fake, io } = await setup();
    fake.runner.lines = async function* failing() {
      yield* [];
      throw new Error('daemon restarted');
    };
    expect(await runOpenLogs(context)).toBe(0);
    expect(io.noted()).toContain('Docker stopped reporting new containers');
  });

  test('opens the logs of the last stack when nothing runs', async () => {
    const { context, dir, fake, log } = await setup({ containers: '' });
    await plantLogs(dir, ['canton.clog']);
    expect(await runOpenLogs(context)).toBe(0);
    expect(fake.calls.at(-1)?.cmd[0]).toBe('lnav');
    expect(await log('canton.clog')).toBe('old');
  });

  test('fails when there is nothing to open', async () => {
    const { context, fake, io } = await setup({ containers: '' });
    expect(await runOpenLogs(context)).toBe(1);
    expect(io.noted()).toContain('There are no logs yet');
    expect(fake.calls.at(-1)?.cmd).not.toContain('-I');
  });

  test.each([null, '0.12.4'])('fails with the download page for lnav %s', async (lnav) => {
    const { context, io } = await setup({ lnav });
    expect(await runOpenLogs(context)).toBe(1);
    expect(io.noted()).toContain('https://lnav.org/downloads');
  });
});
