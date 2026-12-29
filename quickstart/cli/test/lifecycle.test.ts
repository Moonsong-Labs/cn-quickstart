// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { runBuild } from '../src/commands/build.ts';
import { runConsole, runShell } from '../src/commands/console.ts';
import { runClean, runRestart, runStart, runStop } from '../src/commands/stack.ts';
import type { CommandContext } from '../src/lib/context.ts';
import type { Runner } from '../src/lib/exec.ts';
import { scriptedIo } from './io.ts';
import { localnetCache, tempProject } from './project-fixture.ts';
import { fakeRunner, testContext } from './runner.ts';

/** Context for a checkout that already has a party hint. */
async function ctx(
  runner: Runner,
  scripted = scriptedIo([]),
): Promise<{ context: CommandContext; dir: string; noted(): string }> {
  const dir = await tempProject('AUTH_MODE=shared-secret\nPARTY_HINT=App-User-1\n');
  return {
    dir,
    noted: scripted.noted,
    context: testContext(dir, { io: scripted.io, runner }),
  };
}

/** Commands of every recorded call, captures included. */
function commands(calls: { cmd: string[] }[]): string[][] {
  return calls.map((call) => call.cmd);
}

describe('runBuild', () => {
  test('dry-run does not prompt or write when the party hint is missing', async () => {
    const dir = await tempProject();
    const fake = fakeRunner();
    const io = scriptedIo([]);
    /** Dry-run context with no `.env.local`, so setup would otherwise write one. */
    const context = testContext(dir, { io: io.io, dryRun: true, runner: fake.runner });
    expect(await runBuild(context)).toBe(0);
    expect(io.output()).toBe('');
    expect(io.noted()).toContain('No party hint yet');
    expect(fake.calls.map((call) => call.cmd[0])).toEqual(['pnpm', 'pnpm', 'dpm', 'docker']);
  });

  test('stops after the first failing step', async () => {
    const { runner, calls } = fakeRunner([], () => 1);
    const { context } = await ctx(runner);
    expect(await runBuild(context, 'frontend')).toBe(1);
    expect(calls).toHaveLength(1);
  });

  test('builds the backend image', async () => {
    /** Docker info succeeds; nothing else is scripted. */
    const fake = fakeRunner([{ code: 0 }]);
    const { context } = await ctx(fake.runner);
    expect(await runBuild(context, 'backend')).toBe(0);
    expect(commands(fake.calls).some((cmd) => cmd[0] === 'pnpm')).toBe(false);
    expect(fake.calls.at(-1)?.cmd.slice(-2)).toEqual(['build', 'backend-service']);
  });

  test('a backend build requires .env.local', async () => {
    const dir = await tempProject();
    const fake = fakeRunner();
    const io = scriptedIo([]);
    /** Checkout with no `.env.local`, which Compose needs as an env file. */
    const context = testContext(dir, { io: io.io, runner: fake.runner });
    await expect(runBuild(context, 'backend')).rejects.toThrow();
    expect(fake.calls).toHaveLength(0);
  });

  test('a full build compiles Daml once on the host, then builds all images once', async () => {
    const fake = fakeRunner([{ code: 0 }]);
    const { context } = await ctx(fake.runner);
    expect(await runBuild(context)).toBe(0);
    const steps = commands(fake.calls).filter((cmd) => cmd[1] !== 'info');
    expect(steps.map((cmd) => cmd[0])).toEqual(['pnpm', 'pnpm', 'dpm', 'docker']);
    expect(steps[2]).toEqual(['dpm', 'build', '--all']);
    expect(steps[3]?.at(-1)).toBe('build');
  });
});

describe('runStart', () => {
  test('--no-build only starts the containers', async () => {
    const fake = fakeRunner([{ code: 0 }]);
    const { context, noted } = await ctx(fake.runner);
    expect(await runStart(context, true)).toBe(0);
    expect(fake.calls.map((call) => call.cmd[1])).toEqual(['container', 'info', 'compose', 'ps']);
    expect(fake.calls[2]?.cmd.slice(-3)).toEqual(['up', '-d', '--no-recreate']);
    expect(noted()).toContain('http://app-provider.localhost:3000');
  });

  test.each(['1a|ts', '1a|', '1a|offer\n2b|ts'])(
    'refuses a container of an older backend: %j',
    async (containers) => {
      const fake = fakeRunner([{ stdout: `${containers}\n` }]);
      const { context, noted } = await ctx(fake.runner);
      expect(await runStart(context, false)).toBe(1);
      expect(fake.calls).toHaveLength(1);
      expect(noted()).toContain('qs stop');
    },
  );

  test('reuses its own container', async () => {
    const fake = fakeRunner([{ stdout: '1a|offer\n' }]);
    const { context } = await ctx(fake.runner);
    context.env.COMPOSE_PROJECT_NAME = 'custom-project';
    expect(await runStart(context, true)).toBe(0);
    expect(fake.calls[0]?.cmd).toContain('--all');
    expect(fake.calls[0]?.cmd).toContain('label=com.docker.compose.project=custom-project');
    expect(fake.calls[0]?.cmd).toContain('label=com.docker.compose.service=backend-service');
    expect(commands(fake.calls).map((cmd) => cmd.slice(-3))).toContainEqual([
      'up',
      '-d',
      '--no-recreate',
    ]);
  });
});

describe('runRestart', () => {
  test('recreates the backend container after a backend build', async () => {
    const fake = fakeRunner([{ code: 0 }, { code: 0 }, { stdout: 'nginx\nbackend-service\n' }]);
    const { context } = await ctx(fake.runner);
    expect(await runRestart(context, 'backend')).toBe(0);
    const steps = commands(fake.calls)
      .filter((cmd) => cmd.at(-1) === 'backend-service')
      .map((cmd) => cmd.find((arg) => ['build', 'rm', 'up'].includes(arg)));
    expect(steps).toEqual(['build', 'rm', 'up']);
  });

  test('rejects an unknown service and lists the known ones', async () => {
    const fake = fakeRunner([{ code: 0 }, { stdout: 'nginx\nbackend-service\n' }]);
    const { context, noted } = await ctx(fake.runner);
    expect(await runRestart(context, 'nope')).toBe(1);
    expect(noted()).toContain('Unknown service: nope');
    expect(noted()).toContain('nginx');
  });

  test('skips service validation during a cold-cache dry-run and prints the planned commands', async () => {
    /** Recording runner whose capture must not be invoked when the LocalNet cache is absent. */
    const fake = fakeRunner([{ code: 1 }]);
    const { context, dir, noted } = await ctx(fake.runner);
    context.dryRun = true;
    await rm(localnetCache(dir), { recursive: true, force: true });
    expect(await runRestart(context, 'nginx')).toBe(0);
    expect(noted()).toContain('Skipping service validation during dry-run');
    expect(fake.calls.some((call) => call.cmd.includes('--services'))).toBe(false);
    expect(fake.calls.some((call) => call.cmd.includes('rm'))).toBe(true);
    expect(fake.calls.some((call) => call.cmd.includes('up'))).toBe(true);
  });
});

/**
 * Write the build outputs `clean build` removes.
 * Returns the files a dry run must leave in place.
 */
async function plantBuildOutput(dir: string): Promise<string[]> {
  /** Frontend bundle, and two Daml package outputs. */
  const files = [
    join(dir, 'frontend', 'dist', 'index.html'),
    join(dir, 'daml', 'licensing', '.daml', 'dist', 'x.dar'),
    join(dir, 'daml', 'external-test-sources', 'pkg', '.daml', 'dist', 'y.dar'),
  ];
  for (const file of files) {
    await mkdir(join(file, '..'), { recursive: true });
    await writeFile(file, 'keep');
  }
  await writeFile(join(dir, 'daml', 'external-test-sources', 'pkg', 'daml.yaml'), 'name: pkg\n');
  return files;
}

describe('runClean', () => {
  test('clean build removes frontend and Daml output', async () => {
    const fake = fakeRunner();
    const { context, dir } = await ctx(fake.runner);
    const files = await plantBuildOutput(dir);
    expect(await runClean(context, 'build', false)).toBe(0);
    expect(fake.calls).toHaveLength(0);
    for (const file of files) await expect(readFile(file, 'utf8')).rejects.toThrow();
  });

  test('clean build fails when the Daml packages cannot be listed', async () => {
    const fake = fakeRunner();
    const { context, dir } = await ctx(fake.runner);
    /** A file in place of `daml/`, because root can still read a directory with mode 000. */
    await rm(join(dir, 'daml'), { recursive: true });
    await writeFile(join(dir, 'daml'), '');
    await expect(runClean(context, 'build', false)).rejects.toThrow('ENOTDIR');
  });

  test('clean build --dry-run prints the paths and deletes nothing', async () => {
    const fake = fakeRunner();
    const { context, dir, noted } = await ctx(fake.runner);
    context.dryRun = true;
    const files = await plantBuildOutput(dir);
    expect(await runClean(context, 'build', false)).toBe(0);
    for (const file of files) await expect(readFile(file, 'utf8')).resolves.toBe('keep');
    expect(noted()).toContain('rm -rf frontend/dist');
    expect(noted()).toContain('rm -rf daml/licensing/.daml/dist');
    expect(noted()).toContain('rm -rf daml/external-test-sources/pkg/.daml/dist');
    expect(noted()).not.toContain('daml/external-test-sources/.daml/dist');
  });

  test('clean all --dry-run does not prompt and leaves build output in place', async () => {
    const fake = fakeRunner();
    const { context, dir } = await ctx(fake.runner);
    context.dryRun = true;
    const files = await plantBuildOutput(dir);
    expect(await runClean(context, 'all', false)).toBe(0);
    for (const file of files) await expect(readFile(file, 'utf8')).resolves.toBe('keep');
  });

  test('--yes sweeps containers, the network, and volumes', async () => {
    /**
     * Captures in order: docker info and no containers when saving the logs, docker info before
     * `down`, the same first two for the sweep, then container, network, and project volume ids.
     */
    const fake = fakeRunner([
      { code: 0 },
      { stdout: '' },
      { code: 0 },
      { code: 0 },
      { stdout: '' },
      { stdout: 'abc\n' },
      { stdout: 'net\n' },
      { stdout: 'quickstart_pg\n' },
    ]);
    const { context } = await ctx(fake.runner);
    expect(await runClean(context, 'all', true)).toBe(0);
    /** Flat list of arguments, so the filters are easy to find. */
    const args = fake.calls.flatMap((call) => call.cmd);
    expect(args).toContain('network=quickstart');
    expect(args).toContain('name=^quickstart$');
    expect(args).toContain('label=com.docker.compose.project=quickstart');
    expect(args).toContain('abc');
  });

  test('stop and clean docker work by project name without fetching when the LocalNet cache is missing', async () => {
    /** Docker info succeeds. Every later command succeeds. */
    const fake = fakeRunner([{ code: 0 }]);
    /** Checkout whose pinned cache was removed, as after a commit bump while offline. */
    const { context, dir } = await ctx(fake.runner);
    await rm(localnetCache(dir), { recursive: true, force: true });
    expect(await runStop(context)).toBe(0);
    expect(await runClean(context, 'docker', false)).toBe(0);
    expect(fake.calls.some((call) => call.cmd[0] === 'git')).toBe(false);
    /** Every Compose `down`, in order: stop, then `clean docker`. */
    const downs = fake.calls.filter((call) => call.cmd.includes('down')).map((call) => call.cmd);
    expect(downs).toEqual([
      ['docker', 'compose', '-p', 'quickstart', 'down', '--remove-orphans'],
      ['docker', 'compose', '-p', 'quickstart', 'down', '-v', '--remove-orphans'],
    ]);
  });

  test('sweep --dry-run lists what it would remove and deletes nothing', async () => {
    const fake = fakeRunner();
    const { context } = await ctx(fake.runner);
    context.dryRun = true;
    context.env = { DOCKER_NETWORK: 'my-net' };
    expect(await runClean(context, 'sweep', false)).toBe(0);
    const args = fake.calls.flatMap((call) => call.cmd);
    expect(args).toContain('network=my-net');
    expect(args).toContain('label=com.docker.compose.project=quickstart');
    expect(args).not.toContain('rm');
  });

  test('clean console does not need .env.local', async () => {
    const dir = await tempProject();
    const fake = fakeRunner([{ code: 0 }]);
    /** Checkout with no `.env.local`. Removing the container must still run. */
    const context = testContext(dir, { runner: fake.runner });
    expect(await runClean(context, 'console', false)).toBe(0);
    expect(fake.calls.map((call) => call.cmd)).toEqual([
      ['docker', 'info'],
      ['docker', 'rm', '-f', 'canton-console'],
    ]);
  });

  test('console removes only the named container and ignores docker rm', async () => {
    const { runner, calls } = fakeRunner([], () => 1);
    const { context } = await ctx(runner);
    expect(await runClean(context, 'console', false)).toBe(0);
    expect(commands(calls)).toEqual([
      ['docker', 'info'],
      ['docker', 'rm', '-f', 'canton-console'],
    ]);
  });

  test('shell removes only the named container', async () => {
    const fake = fakeRunner([{ code: 0 }]);
    const { context } = await ctx(fake.runner);
    expect(await runClean(context, 'shell', false)).toBe(0);
    expect(fake.calls.map((call) => call.cmd)).toEqual([
      ['docker', 'info'],
      ['docker', 'rm', '-f', 'quickstart-daml-shell'],
    ]);
  });
});

describe('console and shell', () => {
  test('console runs the named container on the app stack', async () => {
    const fake = fakeRunner([{ code: 0 }]);
    const { context, dir } = await ctx(fake.runner);
    expect(await runConsole(context)).toBe(0);
    /** Compose invocation. The info probe is the other call. */
    const cmd = fake.calls[1]?.cmd ?? [];
    expect(cmd.slice(0, 2)).toEqual(['docker', 'compose']);
    expect(cmd).toContain('compose.yaml');
    expect(cmd.slice(-5)).toEqual(['run', '--rm', '--name', 'canton-console', 'console']);
    expect(cmd).toContain(`${localnetCache(dir)}/resource-constraints.yaml`);
  });

  test('shell names the container and uses the daml-shell files', async () => {
    const fake = fakeRunner([{ code: 0 }]);
    const { context, dir } = await ctx(fake.runner);
    expect(await runShell(context)).toBe(0);
    const cmd = fake.calls[1]?.cmd ?? [];
    expect(cmd).toContain(`${dir}/docker/modules/daml-shell/compose.yaml`);
    expect(cmd).toContain(`${dir}/docker/modules/daml-shell/compose.env`);
    expect(cmd.slice(-5)).toEqual(['run', '--rm', '--name', 'quickstart-daml-shell', 'daml-shell']);
    expect(cmd).not.toContain('--profile');
  });
});
