// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { readFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import {
  type ComposeCall,
  composeArgs,
  composeEnv,
  composeExisting,
  composeFetched,
  composeProjectName,
} from '../src/lib/compose.ts';
import type { CommandContext } from '../src/lib/context.ts';
import type { Runner } from '../src/lib/exec.ts';
import { type Project, readProject, type Settings } from '../src/lib/project.ts';
import { scriptedIo } from './io.ts';
import { projectCleaner, TEST_LOCALNET_SHA, tempProject } from './project-fixture.ts';
import { fakeRunner } from './runner.ts';

/** Temp checkouts for Compose cache-fetch tests. */
const cleaner = projectCleaner();

afterEach(() => cleaner.cleanup());

/** Captured `make -n compose-config` argument lists, keyed by the five Makefile variables. */
const cases = JSON.parse(
  readFileSync(new URL('./fixtures/make-compose-args.json', import.meta.url), 'utf8'),
) as Record<string, string[]>;

/**
 * Settings for one fixture key. Paths use the `<project>` prefix the fixture was normalised to.
 */
function settingsFor(key: string): Settings {
  /** `name=value` pairs from the fixture key. */
  const parts = Object.fromEntries(key.split(',').map((item) => item.split('=')));
  return {
    backend: 'java',
    authMode: parts.auth === 'oauth2' ? 'oauth2' : 'shared-secret',
    partyHint: undefined,
    testMode: undefined,
    resourceConstraints: parts.constraints === 'true',
    debug: parts.debug === 'true',
    pqsAppUser: parts.pqsUser === 'on',
    pqsSv: parts.pqsSv === 'on',
    splice: '0.8.4',
    dockerNetwork: 'quickstart',
    modulesDir: '<project>/docker/modules',
    localnetDir: '<project>/.cache/localnet/<sha>',
    composeProjectName: undefined,
    localnetProject: 'localnet',
    extraComposeFiles: [],
    extraEnvFiles: [],
  };
}

describe('composeArgs', () => {
  test('matches make -n compose-config for every profile combination', () => {
    for (const [key, expected] of Object.entries(cases)) {
      /** Arguments our builder produces, wrapped the way Make invokes Compose. */
      const actual = ['docker', 'compose', ...composeArgs(settingsFor(key)), 'config'];
      expect(actual, key).toEqual(expected);
    }
  });

  /** Checks that TypeScript replaces every Java backend file, and keeps user overrides last. */
  test('loads only the TypeScript backend files, before user overrides', () => {
    /** Enable debug so an accidental Java debugger override is visible in the result. */
    const settings = settingsFor('auth=oauth2,constraints=true,debug=true,pqsUser=off,pqsSv=off');
    settings.backend = 'ts';
    settings.extraComposeFiles = ['./mine.yaml'];
    /** Compose applies these arguments in order, with later files taking precedence. */
    const args = composeArgs(settings);
    /** The built-in TS service definition must precede user overrides. */
    const override = './docker/backend-service/compose.ts.yaml';
    expect(args).toContain(override);
    expect(args.indexOf(override)).toBeGreaterThan(
      args.indexOf(`${settings.modulesDir}/pqs/compose.yaml`),
    );
    expect(args.indexOf(override)).toBeLessThan(args.indexOf('./mine.yaml'));
    expect(args).not.toContain('./docker/backend-service/debug.yaml');
    expect(args).not.toContain('./docker/backend-service/compose.java.yaml');
    expect(args).toContain('./docker/backend-service/resource-constraints.ts.yaml');
    expect(args).not.toContain('./docker/backend-service/resource-constraints.java.yaml');
    expect(composeArgs(settings, { stack: 'install-request' })).not.toContain(override);
    expect(composeArgs(settings, { stack: 'daml-shell' })).not.toContain(override);
  });

  test('appends extra files after the built-in lists', () => {
    /** Base settings with one extra compose file and one extra env file. */
    const settings = settingsFor(
      'auth=shared-secret,constraints=false,debug=false,pqsUser=off,pqsSv=off',
    );
    settings.extraComposeFiles = ['./mine.yaml'];
    settings.extraEnvFiles = ['./mine.env'];
    /** Built argument list. */
    const args = composeArgs(settings);
    expect(args.indexOf('./mine.yaml')).toBeGreaterThan(
      args.indexOf('./docker/backend-service/debug.yaml') === -1
        ? args.indexOf(`${settings.modulesDir}/pqs/compose.yaml`)
        : args.indexOf('./docker/backend-service/debug.yaml'),
    );
    expect(args.indexOf('./mine.yaml')).toBeLessThan(args.indexOf('--env-file'));
    expect(args.indexOf('./mine.env')).toBeGreaterThan(
      args.lastIndexOf(`${settings.modulesDir}/pqs/compose.env`),
    );
    expect(args.indexOf('./mine.env')).toBeLessThan(args.indexOf('--profile'));
  });
});

describe('composeEnv', () => {
  test('keeps a shell override and hides file keys the shell did not set', () => {
    /** Checkout with two file keys, one of which the shell also set. */
    const project = {
      dir: '/work/quickstart',
      fileEnv: new Map([
        ['SPLICE_VERSION', '0.8.4'],
        ['AUTH_MODE', 'oauth2'],
      ]),
      fileKeys: new Set(['SPLICE_VERSION', 'AUTH_MODE']),
      hasEnvLocal: true,
      settings: settingsFor('auth=oauth2,constraints=true,debug=false,pqsUser=off,pqsSv=off'),
    } satisfies Project;
    project.settings.modulesDir = '/work/quickstart/docker/modules';
    project.settings.localnetDir = '/work/quickstart/docker/modules/localnet';
    project.settings.splice = '0.8.4';
    /** Child environment. The AUTH_MODE override stays; SPLICE_VERSION is left to the env file. */
    const env = composeEnv({ PATH: '/usr/bin', AUTH_MODE: 'shared-secret', KEEP: 'yes' }, project);
    expect(env.AUTH_MODE).toBe('shared-secret');
    expect(env.SPLICE_VERSION).toBeUndefined();
    expect(env.KEEP).toBe('yes');
    expect(env.PATH).toBe('/usr/bin');
    expect(env.IMAGE_TAG).toBe('0.8.4');
    expect(env.MODULES_DIR).toBe('/work/quickstart/docker/modules');
    expect(env.LOCALNET_DIR).toBe('/work/quickstart/docker/modules/localnet');
  });

  test('keeps TEST_* identity variables that are not in the env files', () => {
    /** Checkout whose files define TEST_MODE and leave the request tag to the process. */
    const project = {
      dir: '/work/quickstart',
      fileEnv: new Map([['TEST_MODE', 'on']]),
      fileKeys: new Set(['TEST_MODE']),
      hasEnvLocal: true,
      settings: settingsFor('auth=oauth2,constraints=true,debug=false,pqsUser=off,pqsSv=off'),
    } satisfies Project;
    /** Child environment. The non-empty TEST_MODE override stays; the other Playwright keys stay too. */
    const env = composeEnv(
      {
        TEST_MODE: 'off',
        TEST_UNIQUE_REQUEST_TAG: 'tag-1',
        TEST_AUTH_APP_USER_WALLET_ADMIN_USER_NAME: 'alice',
        TEST_AUTH_APP_USER_WALLET_ADMIN_USER_ID: 'id-1',
        TEST_APP_USER_PARTY: 'party-1',
      },
      project,
    );
    expect(env.TEST_MODE).toBe('off');
    expect(env.TEST_UNIQUE_REQUEST_TAG).toBe('tag-1');
    expect(env.TEST_AUTH_APP_USER_WALLET_ADMIN_USER_NAME).toBe('alice');
    expect(env.TEST_AUTH_APP_USER_WALLET_ADMIN_USER_ID).toBe('id-1');
    expect(env.TEST_APP_USER_PARTY).toBe('party-1');
  });

  test('drops an empty shell value so Compose reads the env file', () => {
    /** Checkout whose AUTH_MODE is set in a file and blank in the shell. */
    const project = {
      dir: '/work/quickstart',
      fileEnv: new Map([['AUTH_MODE', 'oauth2']]),
      fileKeys: new Set(['AUTH_MODE']),
      hasEnvLocal: true,
      settings: settingsFor('auth=oauth2,constraints=true,debug=false,pqsUser=off,pqsSv=off'),
    } satisfies Project;
    expect(composeEnv({ AUTH_MODE: '' }, project).AUTH_MODE).toBeUndefined();
  });
});

/** Captured `make -n` argument lists for the console, shell, and install request. */
const oneshot = JSON.parse(
  readFileSync(new URL('./fixtures/make-oneshot-args.json', import.meta.url), 'utf8'),
) as Record<string, string[]>;

/**
 * Settings for one console, shell, or install-request fixture key.
 * Constraints default to on, matching the Makefile.
 */
function oneshotSettings(key: string): Settings {
  /** `name=value` pairs from the fixture key. */
  const parts = Object.fromEntries(key.split(',').map((item) => item.split('=')));
  return {
    backend: 'java',
    authMode: parts.auth === 'oauth2' ? 'oauth2' : 'shared-secret',
    partyHint: undefined,
    testMode: undefined,
    resourceConstraints: parts.constraints !== 'false',
    debug: false,
    pqsAppUser: false,
    pqsSv: false,
    splice: '0.8.4',
    dockerNetwork: 'quickstart',
    modulesDir: '<project>/docker/modules',
    localnetDir: '<project>/.cache/localnet/<sha>',
    composeProjectName: undefined,
    localnetProject: 'localnet',
    extraComposeFiles: [],
    extraEnvFiles: [],
  };
}

/**
 * Stack options for a fixture key.
 * The console uses the app stack. The shell and install request use their own files.
 */
function oneshotCall(key: string): ComposeCall {
  /** Target name from the fixture key. */
  const target = key
    .split(',')
    .find((item) => item.startsWith('target='))
    ?.slice('target='.length);
  if (target === 'shell') return { stack: 'daml-shell', constraints: false };
  if (target === 'install-request') return { stack: 'install-request', constraints: false };
  return {};
}

describe('composeArgs console, shell, and install request', () => {
  test('matches make -n up to the run subcommand', () => {
    for (const [key, expected] of Object.entries(oneshot)) {
      /** Index of `run`. The container name is added by the command, not by composeArgs. */
      const runAt = expected.indexOf('run');
      /** Arguments our builder produces, wrapped the way Make invokes Compose. */
      const actual = ['docker', 'compose', ...composeArgs(oneshotSettings(key), oneshotCall(key))];
      expect(actual, key).toEqual(expected.slice(0, runAt));
    }
  });

  test('appends extra env files after the shell env file', () => {
    /** Shared-secret shell settings plus one user env file. */
    const settings = oneshotSettings('target=shell,auth=shared-secret');
    settings.extraEnvFiles = ['./mine.env'];
    /** Built argument list. */
    const args = composeArgs(settings, { stack: 'daml-shell' });
    expect(args.indexOf('./mine.env')).toBeGreaterThan(
      args.indexOf(`${settings.modulesDir}/daml-shell/compose.env`),
    );
  });
});

describe('composeFetched', () => {
  test('fetches LocalNet into the cache before running docker compose when missing', async () => {
    /** Temporary quickstart checkout with shared-secret auth and a cold LocalNet cache. */
    const dir = await tempProject(cleaner.dirs, 'AUTH_MODE=shared-secret\nPARTY_HINT=App-User-1\n');
    /** Expected commit-keyed cache directory, deleted to simulate a cold cache. */
    const cacheDir = join(dir, '.cache', 'localnet', TEST_LOCALNET_SHA);
    await rm(cacheDir, { recursive: true, force: true });
    /** Recorded commands across both git fetch and docker compose. */
    const calls: string[][] = [];
    /** Temporary sparse checkout created by `git init`, populated on `checkout`. */
    let tmp = '';
    /** Runner that populates the sparse checkout on `git checkout` and records every call. */
    const runner: Runner = {
      /** Records `cmd` and plants a stub `compose.yaml` when `git checkout` runs. */
      async run(cmd) {
        calls.push(cmd);
        if (cmd[0] === 'git' && cmd[1] === 'init') tmp = cmd.at(-1) ?? '';
        if (cmd[0] === 'git' && cmd.includes('checkout')) {
          /** Simulated sparse checkout tree. */
          const source = join(tmp, 'cluster/compose/localnet');
          await mkdir(source, { recursive: true });
          await writeFile(join(source, 'compose.yaml'), 'services: {}\n');
        }
        return 0;
      },
      /** Returns empty success because this path issues no captured commands. */
      capture() {
        return Promise.resolve({ code: 0, stdout: '', stderr: '' });
      },
      /** Yields no lines because this path does not stream logs. */
      lines() {
        return (async function* empty() {})();
      },
      /** Returns a finished child because this path spawns no background process. */
      background() {
        return Promise.resolve({ stop() {} });
      },
    };
    /** Loaded checkout whose default `localnetDir` points at the missing cache directory. */
    const project = readProject(dir, {});
    /** Command context wired to the simulated git and Compose runner. */
    const context: CommandContext = {
      io: scriptedIo([]).io,
      env: {},
      cwd: dir,
      cliDir: dir,
      dryRun: false,
      project: dir,
      runner,
    };
    expect(await composeFetched(context, project, ['up', '-d'])).toBe(0);
    expect(calls.some((cmd) => cmd[0] === 'git' && cmd.includes('fetch'))).toBe(true);
    expect(calls.at(-1)?.slice(0, 2)).toEqual(['docker', 'compose']);
    expect(calls.at(-1)).toContain(`${cacheDir}/compose.yaml`);
    expect(calls.at(-1)).toContain(`${dir}/docker/modules/localnet-overrides/compose.yaml`);
  });

  test('refreshes an existing cache directory when override patches change', async () => {
    /** Temporary quickstart checkout with a warm cache before a new patch is added. */
    const dir = await tempProject(cleaner.dirs, 'AUTH_MODE=shared-secret\nPARTY_HINT=App-User-1\n');
    /** Escape-hatch patches directory where a new patch is added after the initial cache. */
    const patchesDir = join(dir, 'docker', 'modules', 'localnet-overrides', 'patches');
    await mkdir(patchesDir, { recursive: true });
    await writeFile(join(patchesDir, '01-change.patch'), 'patch-v1\n');
    /** Recorded commands across both runs. */
    const calls: string[][] = [];
    /** Temporary sparse checkout created by `git init`, populated on `checkout`. */
    let tmp = '';
    /** Runner that populates the sparse checkout and succeeds on git apply and compose. */
    const runner: Runner = {
      /** Records `cmd` and creates the sparse checkout tree during `git checkout`. */
      async run(cmd) {
        calls.push(cmd);
        if (cmd[0] === 'git' && cmd[1] === 'init') tmp = cmd.at(-1) ?? '';
        if (cmd[0] === 'git' && cmd.includes('checkout')) {
          /** Simulated sparse checkout tree. */
          const source = join(tmp, 'cluster/compose/localnet');
          await mkdir(source, { recursive: true });
          await writeFile(join(source, 'compose.yaml'), 'services: {}\n');
        }
        return 0;
      },
      /** Returns empty success because this path issues no captured commands. */
      capture() {
        return Promise.resolve({ code: 0, stdout: '', stderr: '' });
      },
      /** Yields no lines because this path does not stream logs. */
      lines() {
        return (async function* empty() {})();
      },
      /** Returns a finished child because this path spawns no background process. */
      background() {
        return Promise.resolve({ stop() {} });
      },
    };
    /** Loaded checkout pointing at the default commit-keyed cache directory. */
    const project = readProject(dir, {});
    /** Command context wired to the simulated runner. */
    const context: CommandContext = {
      io: scriptedIo([]).io,
      env: {},
      cwd: dir,
      cliDir: dir,
      dryRun: false,
      project: dir,
      runner,
    };
    expect(await composeFetched(context, project, ['up', '-d'])).toBe(0);
    expect(calls.some((cmd) => cmd[0] === 'git' && cmd.includes('apply'))).toBe(true);
    calls.length = 0;
    expect(await composeFetched(context, project, ['up', '-d'])).toBe(0);
    expect(calls.map((cmd) => cmd[0])).toEqual(['docker']);
    await writeFile(join(patchesDir, '01-change.patch'), 'patch-v2\n');
    calls.length = 0;
    expect(await composeFetched(context, project, ['up', '-d'])).toBe(0);
    expect(calls.some((cmd) => cmd[0] === 'git' && cmd.includes('apply'))).toBe(true);
  });

  test('does not fetch when LOCALNET_DIR is explicitly set', async () => {
    /** Temporary quickstart checkout with an explicit offline `LOCALNET_DIR` override. */
    const dir = await tempProject(cleaner.dirs, 'LOCALNET_DIR=/custom/offline/localnet\n');
    /** Recording runner that must only see Docker Compose and no git calls. */
    const fake = fakeRunner();
    /** Loaded checkout whose explicit `LOCALNET_DIR` suppresses auto-fetching. */
    const project = readProject(dir, {});
    /** Command context for the explicit-override Compose invocation. */
    const context: CommandContext = {
      io: scriptedIo([]).io,
      env: {},
      cwd: dir,
      cliDir: dir,
      dryRun: false,
      project: dir,
      runner: fake.runner,
    };
    expect(await composeFetched(context, project, ['up', '-d'])).toBe(0);
    expect(fake.calls.map((call) => call.cmd[0])).toEqual(['docker']);
    expect(fake.calls[0]?.cmd).toContain('/custom/offline/localnet/compose.yaml');
  });

  test('stops before docker compose when the LocalNet fetch fails', async () => {
    /** Temporary quickstart checkout whose missing cache triggers a failing git fetch. */
    const dir = await tempProject(cleaner.dirs, 'AUTH_MODE=shared-secret\n');
    await rm(join(dir, '.cache', 'localnet', TEST_LOCALNET_SHA), { recursive: true, force: true });
    /** Recorded commands. Compose must not run after a failed git fetch. */
    const calls: string[][] = [];
    /** Runner that fails `git fetch` and records every command issued. */
    const runner: Runner = {
      /** Records `cmd` and returns exit 1 on `git fetch`. */
      run(cmd) {
        calls.push(cmd);
        return Promise.resolve(cmd.includes('fetch') ? 1 : 0);
      },
      /** Returns empty success because this path issues no captured commands. */
      capture() {
        return Promise.resolve({ code: 0, stdout: '', stderr: '' });
      },
      /** Yields no lines because this path does not stream logs. */
      lines() {
        return (async function* empty() {})();
      },
      /** Returns a finished child because this path spawns no background process. */
      background() {
        return Promise.resolve({ stop() {} });
      },
    };
    /** Loaded checkout whose default `localnetDir` points at the missing cache directory. */
    const project = readProject(dir, {});
    /** Command context wired to the failing fetch runner. */
    const context: CommandContext = {
      io: scriptedIo([]).io,
      env: {},
      cwd: dir,
      cliDir: dir,
      dryRun: false,
      project: dir,
      runner,
    };
    expect(await composeFetched(context, project, ['up', '-d'])).toBe(1);
    expect(calls.some((cmd) => cmd[0] === 'docker')).toBe(false);
  });
});

/** Command context for `dir` with a recording runner and captured notes. */
function existingContext(dir: string, env: Record<string, string> = {}) {
  /** Runner that records every command and succeeds. */
  const fake = fakeRunner();
  /** Captured notes. */
  const io = scriptedIo([]);
  /** Context for the Compose call under test. */
  const context: CommandContext = {
    io: io.io,
    env,
    cwd: dir,
    cliDir: dir,
    dryRun: false,
    project: dir,
    runner: fake.runner,
  };
  return { context, fake, io };
}

describe('composeExisting', () => {
  test('runs by project name without fetching when the LocalNet cache is missing', async () => {
    /** Checkout whose pinned cache directory is removed, as after a commit bump. */
    const dir = await tempProject(cleaner.dirs, 'AUTH_MODE=shared-secret\n');
    await rm(join(dir, '.cache', 'localnet', TEST_LOCALNET_SHA), { recursive: true, force: true });
    /** Recording context. */
    const { context, fake } = existingContext(dir);
    expect(await composeExisting(context, readProject(dir, {}), ['down'])).toBe(0);
    expect(fake.calls.map((call) => call.cmd)).toEqual([
      ['docker', 'compose', '-p', 'quickstart', 'down'],
    ]);
  });

  test('finds containers named by COMPOSE_PROJECT_NAME in .env.local when the cache is missing', async () => {
    /** Checkout whose `.env.local` names the project and whose cache was removed. */
    const dir = await tempProject(
      cleaner.dirs,
      'AUTH_MODE=shared-secret\nCOMPOSE_PROJECT_NAME=fromlocal\n',
    );
    await rm(join(dir, '.cache', 'localnet', TEST_LOCALNET_SHA), { recursive: true, force: true });
    /** Recording context. */
    const { context, fake } = existingContext(dir);
    expect(await composeExisting(context, readProject(dir, {}), ['down'])).toBe(0);
    expect(fake.calls.map((call) => call.cmd)).toEqual([
      ['docker', 'compose', '-p', 'fromlocal', 'down'],
    ]);
  });

  test('uses the install-request project name for that stack', async () => {
    /** Checkout with a cold cache. */
    const dir = await tempProject(cleaner.dirs, 'AUTH_MODE=shared-secret\n');
    await rm(join(dir, '.cache', 'localnet', TEST_LOCALNET_SHA), { recursive: true, force: true });
    /** Recording context. */
    const { context, fake } = existingContext(dir);
    expect(
      await composeExisting(context, readProject(dir, {}), ['down', '-v'], {
        stack: 'install-request',
        constraints: false,
      }),
    ).toBe(0);
    expect(fake.calls[0]?.cmd).toEqual([
      'docker',
      'compose',
      '-p',
      'create-app-install-request',
      'down',
      '-v',
    ]);
  });

  test('uses the full file list without fetching when the cache exists but its patches changed', async () => {
    /** Checkout with a warm cache and a patch it was not built with. */
    const dir = await tempProject(cleaner.dirs, 'AUTH_MODE=shared-secret\n');
    /** Patch directory read by the staleness check. */
    const patchesDir = join(dir, 'docker', 'modules', 'localnet-overrides', 'patches');
    await mkdir(patchesDir, { recursive: true });
    await writeFile(join(patchesDir, '01-change.patch'), 'patch\n');
    /** Recording context. */
    const { context, fake } = existingContext(dir);
    expect(await composeExisting(context, readProject(dir, {}), ['ps'])).toBe(0);
    expect(fake.calls.map((call) => call.cmd[0])).toEqual(['docker']);
    expect(fake.calls[0]?.cmd).toContain(
      join(dir, '.cache', 'localnet', TEST_LOCALNET_SHA, 'compose.yaml'),
    );
  });
});

describe('composeProjectName', () => {
  test('names each stack after the directory of its first Compose file', async () => {
    /** Checkout whose directory is named `quickstart`. */
    const dir = await tempProject(cleaner.dirs, 'AUTH_MODE=shared-secret\n');
    /** Settings read from the checkout. */
    const project = readProject(dir, {});
    expect(composeProjectName(project)).toBe('quickstart');
    expect(composeProjectName(project, { stack: 'install-request' })).toBe(
      'create-app-install-request',
    );
    expect(composeProjectName(project, { stack: 'daml-shell' })).toBe('daml-shell');
  });

  test('prefers a non-empty COMPOSE_PROJECT_NAME from the shell', async () => {
    /** Checkout read with and without the override. */
    const dir = await tempProject(cleaner.dirs, 'AUTH_MODE=shared-secret\n');
    expect(composeProjectName(readProject(dir, { COMPOSE_PROJECT_NAME: 'mine' }))).toBe('mine');
    expect(composeProjectName(readProject(dir, { COMPOSE_PROJECT_NAME: '' }))).toBe('quickstart');
  });

  test('reads COMPOSE_PROJECT_NAME from .env.local, which the shell still overrides', async () => {
    /** Checkout whose `.env.local` names the project, as Compose reads it from that env file. */
    const dir = await tempProject(
      cleaner.dirs,
      'AUTH_MODE=shared-secret\nCOMPOSE_PROJECT_NAME=fromlocal\n',
    );
    expect(composeProjectName(readProject(dir, {}))).toBe('fromlocal');
    expect(composeProjectName(readProject(dir, {}), { stack: 'install-request' })).toBe(
      'fromlocal',
    );
    expect(composeProjectName(readProject(dir, { COMPOSE_PROJECT_NAME: 'fromshell' }))).toBe(
      'fromshell',
    );
  });
});
