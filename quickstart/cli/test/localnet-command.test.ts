// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runLocalnet } from '../src/commands/localnet.ts';
import type { CommandContext } from '../src/lib/context.ts';
import { scriptedIo } from './io.ts';
import {
  projectCleaner,
  TEST_LOCALNET_REPO,
  TEST_LOCALNET_SHA,
  tempProject,
} from './project-fixture.ts';
import { type Call, fakeRunner } from './runner.ts';

/** Temp checkouts for this file. */
const cleaner = projectCleaner();

afterEach(() => cleaner.cleanup());

/**
 * Checkout with `envLocal` as `.env.local` (none when omitted), a recording runner, and a context
 * for a real run whose process environment is `env`.
 */
async function setup(envLocal?: string, env: Record<string, string> = {}) {
  /** Checkout with a warm LocalNet cache. */
  const dir = await tempProject(cleaner.dirs, envLocal);
  /** Runner whose Docker check and commands all succeed. */
  const fake = fakeRunner();
  /** Context for a real run. */
  const context: CommandContext = {
    io: scriptedIo([]).io,
    env,
    cwd: dir,
    cliDir: dir,
    dryRun: false,
    project: dir,
    runner: fake.runner,
  };
  return { dir, fake, context };
}

/** Recorded `docker compose` commands, leaving out the Docker check and any git calls. */
function composeCalls(calls: Call[]): string[][] {
  return calls.map((call) => call.cmd).filter((cmd) => cmd[1] === 'compose');
}

describe('runLocalnet', () => {
  test('start runs LocalNet alone under the pinned project name, without .env.local', async () => {
    const { dir, fake, context } = await setup();
    /** Cache directory for the pinned commit. */
    const cache = join(dir, '.cache', 'localnet', TEST_LOCALNET_SHA);
    /** Override module in the checkout. */
    const overrides = join(dir, 'docker', 'modules', 'localnet-overrides');
    expect(await runLocalnet(context, 'start')).toBe(0);
    expect(composeCalls(fake.calls)).toEqual([
      [
        'docker',
        'compose',
        '-p',
        'localnet',
        '--env-file',
        `${cache}/compose.env`,
        '--env-file',
        `${cache}/env/common.env`,
        '--env-file',
        `${overrides}/localnet.env`,
        '-f',
        `${cache}/compose.yaml`,
        '-f',
        `${overrides}/compose.yaml`,
        '-f',
        `${cache}/resource-constraints.yaml`,
        '--profile',
        'sv',
        '--profile',
        'app-provider',
        '--profile',
        'app-user',
        'up',
        '-d',
      ],
    ]);
  });

  test.each([
    ['stop', ['down']],
    ['clean', ['down', '-v']],
    ['status', ['ps']],
  ] as const)(
    '%s works by project name without fetching when the cache is missing',
    async (action, args) => {
      const { dir, fake, context } = await setup();
      await rm(join(dir, '.cache', 'localnet', TEST_LOCALNET_SHA), {
        recursive: true,
        force: true,
      });
      expect(await runLocalnet(context, action)).toBe(0);
      expect(fake.calls.some((call) => call.cmd[0] === 'git')).toBe(false);
      expect(composeCalls(fake.calls)).toEqual([['docker', 'compose', '-p', 'localnet', ...args]]);
    },
  );

  test('reads LOCALNET_DIR and MODULES_DIR from .env.local and does not fetch an explicit LOCALNET_DIR', async () => {
    const { dir, fake, context } = await setup(
      'LOCALNET_DIR=../offline-localnet\nMODULES_DIR=../my-modules\n',
    );
    /** Offline LocalNet copy. `.env.local` paths are relative to the checkout, so it sits beside it. */
    const localnet = join(dir, '..', 'offline-localnet');
    await mkdir(localnet, { recursive: true });
    expect(await runLocalnet(context, 'start')).toBe(0);
    expect(fake.calls.some((call) => call.cmd[0] === 'git')).toBe(false);
    /** The single Compose command. */
    const cmd = composeCalls(fake.calls)[0] ?? [];
    expect(cmd).toContain(`${localnet}/compose.yaml`);
    expect(cmd).toContain(`${join(dir, '..', 'my-modules')}/localnet-overrides/compose.yaml`);
  });

  test('start refuses an invalid localnet row before Compose runs, even when its directory exists', async () => {
    const { dir, fake, context } = await setup();
    await writeFile(
      join(dir, 'links.csv'),
      `${TEST_LOCALNET_REPO},e214318,cluster/compose/localnet,.cache\n`,
    );
    await mkdir(join(dir, '.cache', 'localnet', 'e214318'), { recursive: true });
    await expect(runLocalnet(context, 'start')).rejects.toThrow("Vendor commit 'e214318'");
    expect(composeCalls(fake.calls)).toEqual([]);
    expect(fake.calls.some((call) => call.cmd[0] === 'git')).toBe(false);
  });

  test('stop ignores the path from an invalid localnet row and works by project name', async () => {
    const { dir, fake, context } = await setup();
    await writeFile(
      join(dir, 'links.csv'),
      `${TEST_LOCALNET_REPO},e214318,cluster/compose/localnet,.cache\n`,
    );
    await mkdir(join(dir, '.cache', 'localnet', 'e214318'), { recursive: true });
    expect(await runLocalnet(context, 'stop')).toBe(0);
    expect(composeCalls(fake.calls)).toEqual([['docker', 'compose', '-p', 'localnet', 'down']]);
  });

  test('a non-empty COMPOSE_PROJECT_NAME replaces the pinned project name, with or without files', async () => {
    const { dir, fake, context } = await setup(undefined, { COMPOSE_PROJECT_NAME: 'mine' });
    expect(await runLocalnet(context, 'start')).toBe(0);
    await rm(join(dir, '.cache', 'localnet', TEST_LOCALNET_SHA), { recursive: true, force: true });
    expect(await runLocalnet(context, 'stop')).toBe(0);
    /** Both Compose commands, with files and then by name. */
    const [start, stop] = composeCalls(fake.calls);
    expect(start?.slice(0, 4)).toEqual(['docker', 'compose', '-p', 'mine']);
    expect(stop).toEqual(['docker', 'compose', '-p', 'mine', 'down']);
  });

  test('does not pass the caller GIT_DIR to the fetch', async () => {
    const { dir, fake, context } = await setup(undefined, { GIT_DIR: '/elsewhere/.git' });
    await rm(join(dir, '.cache', 'localnet', TEST_LOCALNET_SHA), { recursive: true, force: true });
    await runLocalnet(context, 'start').catch(() => undefined);
    /** Git commands the fetch ran. */
    const git = fake.calls.filter((call) => call.cmd[0] === 'git');
    expect(git.length).toBeGreaterThan(0);
    expect(git.filter((call) => call.env?.GIT_DIR !== undefined)).toEqual([]);
  });

  test('keeps its own project when .env.local names the app project', async () => {
    const { fake, context } = await setup('COMPOSE_PROJECT_NAME=quickstart-fork\n');
    expect(await runLocalnet(context, 'clean')).toBe(0);
    expect(composeCalls(fake.calls)[0]?.slice(0, 4)).toEqual([
      'docker',
      'compose',
      '-p',
      'localnet',
    ]);
  });
});
