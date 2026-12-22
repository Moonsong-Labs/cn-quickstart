// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { existsSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import type { CommandContext } from './context.ts';
import { definedEnv, loggedRun } from './exec.ts';
import { ensureLocalnet, localnetPresent } from './localnet.ts';
import type { Project, Settings } from './project.ts';

/**
 * Which Compose project a command runs.
 * `app` is the Quickstart stack. `daml-shell` and `install-request` are the two one-shot projects.
 * `localnet` is Splice LocalNet on its own, without the application, for `qs localnet`.
 */
export type ComposeStack = 'app' | 'daml-shell' | 'install-request' | 'localnet';

/** Which stack to run, and whether it wants the resource-constraint files. */
export type ComposeCall = {
  /** When false, constraint files are left out even if the settings enable them. Defaults to true. Ignored except for `app`. */
  constraints?: boolean;
  /** Compose project. Defaults to `app`. */
  stack?: ComposeStack;
};

/**
 * Env files shared by every stack, in the order Compose merges them.
 * Keycloak's file is included only for `oauth2`.
 */
function baseEnvFiles(settings: Settings): string[] {
  /** Loads the selected local configuration after the checkout defaults. */
  const envFiles = [
    '--env-file',
    '.env',
    '--env-file',
    settings.localEnvFile ?? '.env.local',
    '--env-file',
    `${settings.localnetDir}/compose.env`,
    '--env-file',
    `${settings.localnetDir}/env/common.env`,
    '--env-file',
    `${settings.modulesDir}/localnet-overrides/localnet.env`,
  ];
  if (settings.authMode === 'oauth2') {
    envFiles.push('--env-file', `${settings.modulesDir}/keycloak/compose.env`);
  }
  envFiles.push('--env-file', `${settings.modulesDir}/pqs/compose.env`);
  return envFiles;
}

/** `QS_EXTRA_ENV_FILES`, each prefixed so Compose treats it as an env file. */
function extraEnvArgs(settings: Settings): string[] {
  const args: string[] = [];
  for (const extra of settings.extraEnvFiles) args.push('--env-file', extra);
  return args;
}

/**
 * Arguments for the LocalNet-only stack: the pinned project name, LocalNet's env files and the
 * override env file, LocalNet's Compose file and the override Compose file, then LocalNet's
 * constraint file when constraints are on, then the three validator profiles.
 * Leaves out `.env`, `.env.local`, the application modules and `QS_EXTRA_*`, as the stack has no application.
 */
function localnetArgs(settings: Settings, constraints: boolean): string[] {
  const args = [
    '-p',
    settings.localnetProject,
    '--env-file',
    `${settings.localnetDir}/compose.env`,
    '--env-file',
    `${settings.localnetDir}/env/common.env`,
    '--env-file',
    `${settings.modulesDir}/localnet-overrides/localnet.env`,
    '-f',
    `${settings.localnetDir}/compose.yaml`,
    '-f',
    `${settings.modulesDir}/localnet-overrides/compose.yaml`,
  ];
  if (constraints && settings.resourceConstraints) {
    args.push('-f', `${settings.localnetDir}/resource-constraints.yaml`);
  }
  for (const profile of ['sv', 'app-provider', 'app-user']) args.push('--profile', profile);
  return args;
}

/**
 * Arguments between `docker compose` and the subcommand.
 * `app` passes files, env files, profiles, then constraint files.
 * `daml-shell` and `install-request` use their own first file and no profiles or constraint files.
 * `localnet` is described at `localnetArgs`.
 * Extra files from `QS_EXTRA_*` are appended to their own list. Extra Compose files apply to `app` only.
 */
export function composeArgs(settings: Settings, opts?: ComposeCall): string[] {
  const stack = opts?.stack ?? 'app';
  if (stack === 'localnet') return localnetArgs(settings, opts?.constraints ?? true);
  if (stack === 'daml-shell') {
    return [
      '-f',
      `${settings.modulesDir}/daml-shell/compose.yaml`,
      ...baseEnvFiles(settings),
      '--env-file',
      `${settings.modulesDir}/daml-shell/compose.env`,
      ...extraEnvArgs(settings),
    ];
  }
  if (stack === 'install-request') {
    return [
      '-f',
      'docker/create-app-install-request/compose.yaml',
      ...baseEnvFiles(settings),
      ...extraEnvArgs(settings),
    ];
  }
  /** Compose files, in merge order. Later files override earlier ones. */
  const files = [
    '-f',
    'compose.yaml',
    '-f',
    `${settings.localnetDir}/compose.yaml`,
    '-f',
    `${settings.modulesDir}/localnet-overrides/compose.yaml`,
  ];
  if (settings.authMode === 'oauth2') {
    files.push('-f', `${settings.modulesDir}/keycloak/compose.yaml`);
  }
  files.push(
    '-f',
    `${settings.modulesDir}/splice-onboarding/compose.yaml`,
    '-f',
    `${settings.modulesDir}/pqs/compose.yaml`,
  );
  files.push('-f', `./docker/backend-service/compose.${settings.backend}.yaml`);
  if (settings.backend === 'java' && settings.debug) {
    files.push('-f', './docker/backend-service/debug.yaml');
  }
  for (const extra of settings.extraComposeFiles) files.push('-f', extra);

  const envFiles = [...baseEnvFiles(settings), ...extraEnvArgs(settings)];

  const profiles = ['app-provider', 'app-user', 'sv', 'swagger-ui'];
  if (settings.authMode === 'oauth2') profiles.push('keycloak');
  profiles.push('pqs-app-provider');
  if (settings.pqsAppUser) profiles.push('pqs-app-user');
  if (settings.pqsSv) profiles.push('pqs-sv');

  const args = [...files, ...envFiles];
  for (const profile of profiles) args.push('--profile', profile);

  if ((opts?.constraints ?? true) && settings.resourceConstraints) {
    args.push('-f', `${settings.localnetDir}/resource-constraints.yaml`);
    if (settings.authMode === 'oauth2') {
      args.push('-f', `${settings.modulesDir}/keycloak/resource-constraints.yaml`);
    }
    args.push(
      '-f',
      `${settings.modulesDir}/splice-onboarding/resource-constraints.yaml`,
      '-f',
      `${settings.modulesDir}/pqs/resource-constraints.yaml`,
      '-f',
      `./docker/backend-service/resource-constraints.${settings.backend}.yaml`,
    );
  }
  return args;
}

/**
 * Environment for a Compose child.
 * A non-empty parent value is kept, so Compose interpolation honours the same
 * override as the files and profiles (`KEY=value qs start`).
 * A file key the parent left unset or empty is removed, so Compose reads that one
 * from the env files. `MODULES_DIR`, `LOCALNET_DIR`, and `IMAGE_TAG` are then set
 * to the resolved values.
 */
export function composeEnv(
  env: Record<string, string | undefined>,
  project: Project,
): Record<string, string> {
  const child = definedEnv(env);
  for (const key of project.fileKeys) {
    const fromParent = env[key];
    if (fromParent === undefined || fromParent.length === 0) delete child[key];
  }
  child.MODULES_DIR = project.settings.modulesDir;
  child.LOCALNET_DIR = project.settings.localnetDir;
  child.IMAGE_TAG = project.settings.splice;
  return child;
}

/**
 * Compose's own form of a project name: lower case, only `a-z`, `0-9`, `_` and `-`,
 * with leading `_` and `-` removed. Matches what Compose does to a directory name.
 */
function normalizeProjectName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .replace(/^[_-]+/, '');
}

/**
 * Compose project name that `composeArgs` gives `opts`'s stack.
 * A `-p` in those arguments wins, as it does in Compose; only the `localnet` stack has one.
 * Next, `COMPOSE_PROJECT_NAME` from the environment or from the env files the other stacks pass.
 * Otherwise it is the normalized name of the directory holding the first `-f` file,
 * resolved from the checkout: `quickstart` for the app stack, for example.
 * Does not read a `name:` in a Compose file; `resolveProjectName` does.
 */
export function composeProjectName(project: Project, opts?: ComposeCall): string {
  const args = composeArgs(project.settings, opts);
  const pinned = args.indexOf('-p');
  if (pinned !== -1 && args[pinned + 1] !== undefined) return args[pinned + 1] as string;
  if (project.settings.composeProjectName !== undefined) return project.settings.composeProjectName;
  const first = args[args.indexOf('-f') + 1] ?? 'compose.yaml';
  return normalizeProjectName(basename(dirname(resolve(project.dir, first))));
}

/**
 * `composeProjectName`, or the `name:` that an extra Compose file sets.
 * Compose reads only the extra files for this, because the checkout and LocalNet files set no name.
 * So it works without the LocalNet files.
 * Throws when an extra env or Compose file cannot be read, because a guess could stop or delete
 * another project.
 */
export async function resolveProjectName(
  ctx: CommandContext,
  project: Project,
  opts?: ComposeCall,
): Promise<string> {
  const { settings } = project;
  const missing = settings.extraEnvFiles.find((file) => !existsSync(resolve(project.dir, file)));
  if (missing !== undefined) {
    throw new Error(`QS_EXTRA_ENV_FILES lists a file that does not exist: ${missing}`);
  }
  const extraFiles = (opts?.stack ?? 'app') === 'app' ? settings.extraComposeFiles : [];
  if (settings.composeProjectName !== undefined || extraFiles.length === 0) {
    return composeProjectName(project, opts);
  }
  const files = extraFiles.flatMap((file) => ['-f', file]);
  const envFiles = ['--env-file', '.env', '--env-file', settings.localEnvFile ?? '.env.local'];
  const config = await ctx.runner.capture(
    [
      ...['docker', 'compose', '--project-directory', '.', ...files],
      ...[...envFiles, ...extraEnvArgs(settings)],
      ...['config', '--no-consistency', '--format', 'json'],
    ],
    { cwd: project.dir, env: composeEnv(ctx.env, project) },
  );
  if (config.code !== 0) {
    throw new Error(`Could not read the Compose project name.\n${config.stderr.trim()}`);
  }
  return (JSON.parse(config.stdout) as { name: string }).name;
}

/**
 * Fetch LocalNet into the cache when it is missing or its patches changed, then run `compose`.
 * For commands that create containers or read the full configuration. A failed fetch returns
 * its status and Compose does not run. An explicit `LOCALNET_DIR` is never fetched.
 */
export async function composeFetched(
  ctx: CommandContext,
  project: Project,
  args: string[],
  opts?: ComposeCall,
): Promise<number> {
  const fetched = await ensureLocalnet(ctx, project);
  if (fetched !== 0) return fetched;
  return compose(ctx, project, args, opts);
}

/**
 * Run `compose` against containers that already exist, without fetching LocalNet.
 * For `down`, `ps` and `logs`. Uses the full file list when the LocalNet directory exists,
 * even if its patches are out of date. Otherwise runs `docker compose -p <name> <args>` with
 * no files, which Compose resolves from the containers' project labels. That works offline
 * and after the pinned commit changes.
 */
export async function composeExisting(
  ctx: CommandContext,
  project: Project,
  args: string[],
  opts?: ComposeCall,
): Promise<number> {
  if (await localnetPresent(project)) return compose(ctx, project, args, opts);
  const name = await resolveProjectName(ctx, project, opts);
  ctx.io.note(`LocalNet files are missing; running Compose by project name '${name}'.\n`);
  return loggedRun(ctx.io, ctx.runner, ['docker', 'compose', '-p', name, ...args], {
    cwd: project.dir,
    env: composeEnv(ctx.env, project),
  });
}

/**
 * Run `docker compose` with the quickstart files.
 * Prints the command, then runs it in the checkout directory. Does not fetch LocalNet;
 * callers choose `composeFetched` or `composeExisting` for that.
 * Constraint files are included when the settings leave them on.
 */
export async function compose(
  ctx: CommandContext,
  project: Project,
  args: string[],
  opts?: ComposeCall,
): Promise<number> {
  const cmd = ['docker', 'compose', ...composeArgs(project.settings, opts), ...args];
  return loggedRun(ctx.io, ctx.runner, cmd, {
    cwd: project.dir,
    env: composeEnv(ctx.env, project),
  });
}
