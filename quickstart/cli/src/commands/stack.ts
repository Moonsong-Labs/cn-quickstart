// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { Argument, type Command, CommanderError } from 'commander';
import {
  type ComposeCall,
  composeArgs,
  composeEnv,
  composeExisting,
  composeFetched,
  composeProjectName,
} from '../lib/compose.ts';
import type { CommandContext } from '../lib/context.ts';
import { ensureDocker } from '../lib/docker.ts';
import { damlYamlFiles } from '../lib/dpm.ts';
import type { Captured } from '../lib/exec.ts';
import { definedEnv, formatCommand, loggedRun } from '../lib/exec.ts';
import { ensureLocalnet } from '../lib/localnet.ts';
import { type Backend, composeProject, type Project, projectFromContext } from '../lib/project.ts';
import { askYesNo } from '../lib/prompts.ts';
import type { CommandDeps } from '../lib/register.ts';
import { step } from '../lib/step.ts';
import { aside, bad, paint } from '../lib/style.ts';
import { runBuild } from './build.ts';
import { runCapture, runOpenLogs, saveLogs } from './capture.ts';
import { openTargetUrl } from './open.ts';

/**
 * Docker preflight, then `composeFetched`, which fetches LocalNet when it is missing or stale.
 * For commands that create containers. The preflight is skipped for `--dry-run`.
 * A stopped daemon returns 1 before anything is fetched. `opts` chooses the stack; omitting it runs the app stack.
 */
async function composeReady(
  ctx: CommandContext,
  project: Project,
  args: string[],
  opts?: ComposeCall,
): Promise<number> {
  const docker = await ensureDocker(ctx);
  if (docker !== 0) return docker;
  return composeFetched(ctx, project, args, opts);
}

/**
 * Docker preflight, then `composeExisting`, which never fetches LocalNet.
 * For `down`, `ps` and `logs`, so they work offline and after the pinned commit changes.
 * The preflight is skipped for `--dry-run`. `opts` chooses the stack; omitting it runs the app stack.
 */
async function composeReadyExisting(
  ctx: CommandContext,
  project: Project,
  args: string[],
  opts?: ComposeCall,
): Promise<number> {
  const docker = await ensureDocker(ctx);
  if (docker !== 0) return docker;
  return composeExisting(ctx, project, args, opts);
}

/**
 * `docker compose` with the quickstart files, collecting the output.
 * Ensures the pinned LocalNet cache is populated before reading config.
 * Used to list service names. Dry-run still runs this, because it only reads config.
 */
async function composeCapture(
  ctx: CommandContext,
  project: Project,
  args: string[],
): Promise<Captured> {
  const fetched = await ensureLocalnet(ctx, project);
  if (fetched !== 0) return { code: fetched, stdout: '', stderr: '' };
  return ctx.runner.capture(['docker', 'compose', ...composeArgs(project.settings), ...args], {
    cwd: project.dir,
    env: composeEnv(ctx.env, project),
  });
}

/** Image `compose.ts.yaml` gives the TypeScript backend. Used only for unlabeled containers. */
const TS_BACKEND_IMAGE = 'quickstart-backend-ts:local';

/** Label each backend Compose file puts on `backend-service`, with the `BACKEND` value. */
const BACKEND_LABEL = 'quickstart.backend';

/** Names for the `BACKEND` values in messages. */
const BACKEND_NAMES: Record<Backend, string> = { java: 'Java', ts: 'TypeScript' };

/**
 * Backend an existing `backend-service` container runs, from `label|image` as `docker inspect`
 * printed it. The label wins, so an image replaced in an extra Compose file still counts.
 * A container from before the label existed falls back to the image: the TypeScript image, or
 * Java for any other. Returns undefined when nothing was printed.
 */
export function existingBackend(inspected: string): Backend | undefined {
  const [label = '', image = ''] = inspected.trim().split('|');
  if (label === 'java' || label === 'ts') return label;
  if (image === '') return undefined;
  return image === TS_BACKEND_IMAGE ? 'ts' : 'java';
}

/**
 * Return 1, with a message, when the `backend-service` container, running or stopped, belongs
 * to the other backend. `up --no-recreate` would keep that container and still report success.
 * Returns 0 when it matches, when there is no container, or when Docker cannot be asked.
 * Reads only, so it also runs for `--dry-run`.
 */
async function checkExistingBackend(ctx: CommandContext, project: Project): Promise<number> {
  /** Label and image of the existing container. Non-zero status means none, or no Docker. */
  const inspected = await ctx.runner.capture(
    [
      'docker',
      'container',
      'inspect',
      '--format',
      `{{index .Config.Labels "${BACKEND_LABEL}"}}|{{.Config.Image}}`,
      'backend-service',
    ],
    { cwd: project.dir, env: definedEnv(ctx.env) },
  );
  if (inspected.code !== 0) return 0;
  const existing = existingBackend(inspected.stdout);
  const selected = project.settings.backend;
  if (existing === undefined || existing === selected) return 0;
  ctx.io.note(
    `${bad(`The ${BACKEND_NAMES[existing]} backend container exists, but BACKEND selects ${BACKEND_NAMES[selected]}.`)}\n`,
  );
  ctx.io.note(`${aside('Run qs stop first. It keeps the LocalNet volumes.')}\n`);
  return 1;
}

/** Print which backend this command builds and starts, and the setting that chose it. */
function noteBackend(ctx: CommandContext, project: Project): void {
  /** Selected backend. Java unless `BACKEND` says otherwise. */
  const backend = project.settings.backend;
  ctx.io.note(`${aside(`Backend    ${BACKEND_NAMES[backend]} (BACKEND=${backend})`)}\n`);
}

/**
 * Build unless `noBuild`, then start the stack in the background.
 * Prints the selected backend, then fails before building when the existing backend container
 * is the other backend.
 * Saves the container logs to `logs/` once the start ends, so a failed start can be read.
 * Prints the two UIs and the logs commands when the start succeeds.
 */
export async function runStart(ctx: CommandContext, noBuild: boolean): Promise<number> {
  const selected = projectFromContext(ctx);
  noteBackend(ctx, selected);
  /** Backend check. Runs first, so a mismatch does not wait for a build. */
  const matched = await checkExistingBackend(ctx, selected);
  if (matched !== 0) return matched;
  if (!noBuild) {
    const built = await runBuild(ctx);
    if (built !== 0) return built;
  }
  /** Checkout reread so a build that ran setup is visible. */
  const project = composeProject(ctx);
  const status = await step(ctx.io, 'Starting Quickstart', 'Quickstart is starting', () =>
    composeReady(ctx, project, ['up', '-d', '--no-recreate']),
  );
  await saveLogs(ctx, project);
  if (status !== 0) return status;
  ctx.io.note(`${aside(`App UI     ${openTargetUrl('app')}`)}\n`);
  ctx.io.note(`${aside(`App user   ${openTargetUrl('app-user-wallet')}`)}\n`);
  ctx.io.note(`${aside('Logs       qs logs -f, or qs logs --open for lnav')}\n`);
  return 0;
}

/**
 * Save the container logs to `logs/`, then stop the stack, including the resource-constraint files.
 * Never fetches LocalNet; without the LocalNet files it stops the containers by project name.
 * `--remove-orphans` also stops the services that the current files leave out, such as Keycloak
 * after `AUTH_MODE` changes from `oauth2`. Plain `down` leaves those containers running.
 */
export async function runStop(ctx: CommandContext): Promise<number> {
  const project = composeProject(ctx);
  const docker = await ensureDocker(ctx);
  if (docker !== 0) return docker;
  await saveLogs(ctx, project);
  return composeExisting(ctx, project, ['down', '--remove-orphans']);
}

/** Show `docker compose ps`. Never fetches LocalNet. */
export async function runStatus(ctx: CommandContext): Promise<number> {
  return composeReadyExisting(ctx, composeProject(ctx), ['ps']);
}

/**
 * Show logs. `follow` adds `-f`. `services` limits the output to those names.
 * Never fetches LocalNet.
 */
export async function runLogs(
  ctx: CommandContext,
  follow: boolean,
  services: string[],
): Promise<number> {
  /** `-f` comes before the service names. */
  const args = ['logs', ...(follow ? ['-f'] : []), ...services];
  return composeReadyExisting(ctx, composeProject(ctx), args);
}

/**
 * Pass `args` through to `docker compose` with the quickstart files added.
 * Fetches LocalNet first, because `args` can be any subcommand, including `up`.
 * Nothing is written to stdout except what Compose itself prints.
 */
export async function runCompose(ctx: CommandContext, args: string[]): Promise<number> {
  if (args.length === 0) throw new Error('Give a compose command, for example: qs compose config');
  return composeReady(ctx, composeProject(ctx), args);
}

/**
 * Restart the whole stack, the backend, the frontend, or one Compose service.
 * `backend` and `frontend` rebuild first. Any other name is checked against `config --services`.
 */
export async function runRestart(ctx: CommandContext, target?: string): Promise<number> {
  if (target === undefined) {
    const stopped = await runStop(ctx);
    if (stopped !== 0) return stopped;
    return runStart(ctx, false);
  }
  if (target === 'backend') return restartBackend(ctx);
  if (target === 'frontend') return restartFrontend(ctx);
  return restartService(ctx, target);
}

/** Print the selected backend, rebuild it, then recreate the tenant registration container. */
async function restartBackend(ctx: CommandContext): Promise<number> {
  noteBackend(ctx, projectFromContext(ctx));
  /** Backend build. Includes the Daml compile, because this path did not just run `dpm`. */
  const built = await runBuild(ctx, 'backend');
  if (built !== 0) return built;
  const project = composeProject(ctx);
  /** `-s` stops it first. */
  const removed = await composeReady(ctx, project, ['rm', '-s', '-f', 'backend-service']);
  if (removed !== 0) return removed;
  /** Remove the tenant container so the next `up` recreates it. */
  const tenant = await composeReady(ctx, project, ['rm', '-s', '-f', 'register-app-user-tenant']);
  if (tenant !== 0) return tenant;
  return composeReady(ctx, project, ['up', '-d', '--no-recreate', 'register-app-user-tenant']);
}

/** Rebuild the frontend and restart nginx, which serves `frontend/dist`. */
async function restartFrontend(ctx: CommandContext): Promise<number> {
  const built = await runBuild(ctx, 'frontend');
  if (built !== 0) return built;
  return composeReady(ctx, composeProject(ctx), ['restart', 'nginx']);
}

/**
 * Recreate one service. The name has to appear in `docker compose config --services`.
 * A typo prints that list instead of asking Compose to create an unknown service.
 */
async function restartService(ctx: CommandContext, name: string): Promise<number> {
  const project = composeProject(ctx);
  /** Daemon check. A stopped daemon is reported before the service list is read. */
  const docker = await ensureDocker(ctx);
  if (docker !== 0) return docker;
  /** True when a cold-cache dry-run has no fetched LocalNet files for `config --services` to read. */
  const coldDryRun =
    ctx.dryRun &&
    !project.settings.localnetDirExplicit &&
    !existsSync(project.settings.localnetDir);
  if (coldDryRun) {
    ctx.io.note(
      `${aside('Skipping service validation during dry-run because the LocalNet cache is missing.')}\n`,
    );
  } else {
    const listed = await composeCapture(ctx, project, ['config', '--services']);
    if (listed.code !== 0) {
      ctx.io.note(`${bad('Could not list Compose services.')}\n`);
      return listed.code;
    }
    const names = listed.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (!names.includes(name)) {
      ctx.io.note(`${bad(`Unknown service: ${name}`)}\n`);
      ctx.io.note(`${aside(names.join(', '))}\n`);
      return 1;
    }
  }
  /** Remove the old container, then start a new one without recreating its dependencies. */
  const removed = await composeReady(ctx, project, ['rm', '-s', '-f', name]);
  if (removed !== 0) return removed;
  return composeReady(ctx, project, ['up', '-d', '--no-recreate', name]);
}

/**
 * What `qs clean` deletes.
 * `sweep` is the leftover containers, network, and volumes only.
 * `console` and `shell` remove one named container and leave the stack running.
 */
export type CleanTarget = 'build' | 'docker' | 'sweep' | 'all' | 'console' | 'shell';

/**
 * Delete build output, Docker state, leftover Docker objects, or all of them.
 * `all` asks for confirmation unless `yes` or `--dry-run`. Declining leaves everything in place and returns 0.
 * `console` and `shell` only remove that container. A `docker rm` failure is ignored.
 * `sweep` does not ask.
 */
export async function runClean(
  ctx: CommandContext,
  target: CleanTarget,
  yes: boolean,
): Promise<number> {
  if (target === 'console') return removeNamedContainer(ctx, 'canton-console');
  if (target === 'shell') return removeNamedContainer(ctx, 'quickstart-daml-shell');
  if (target === 'all' && !yes && !ctx.dryRun) {
    if (process.stdin.isTTY !== true) {
      throw new Error('Pass --yes to remove containers and volumes without a prompt.');
    }
    /** Answer. Empty input means no. */
    const agreed = await askYesNo(
      ctx.io,
      'Remove all Quickstart containers, the quickstart network and its volumes',
      false,
    );
    if (!agreed) {
      ctx.io.note(`${aside('Left everything in place.')}\n`);
      return 0;
    }
  }
  if (target === 'build' || target === 'all') {
    const status = await cleanBuild(ctx);
    if (status !== 0) return status;
  }
  if (target === 'docker' || target === 'all') {
    const status = await cleanDocker(ctx);
    if (status !== 0) return status;
  }
  if (target === 'sweep' || target === 'all') return cleanSweep(ctx);
  return 0;
}

/**
 * `./gradlew clean`, then `frontend/dist` and each package's `.daml/dist`.
 * Missing directories are ignored. `--dry-run` prints those paths and deletes nothing.
 * A Gradle failure leaves the extra directories in place.
 */
async function cleanBuild(ctx: CommandContext): Promise<number> {
  /** `.env.local` is not required. */
  const project = projectFromContext(ctx);
  return step(ctx.io, 'Removing build output', 'Build output removed', async () => {
    const status = await loggedRun(ctx.io, ctx.runner, ['./gradlew', 'clean'], {
      cwd: project.dir,
      env: definedEnv(ctx.env),
    });
    if (status !== 0) return status;
    const packages = await damlYamlFiles(join(project.dir, 'daml'));
    const extra = [
      join(project.dir, 'frontend', 'dist'),
      ...packages.map((file) => join(dirname(file), '.daml', 'dist')),
    ];
    if (ctx.dryRun) {
      for (const path of extra) {
        /** Same line `loggedRun` prints, so a dry run shows the deletion it will not perform. */
        const line = formatCommand(['rm', '-rf', relative(project.dir, path)]);
        ctx.io.note(`${paint('dim', `$ ${line}`)}\n`);
      }
      return 0;
    }
    for (const path of extra) await rm(path, { recursive: true, force: true });
    return 0;
  });
}

/**
 * Remove one leftover container by name.
 * `docker rm` status is ignored. A stopped daemon returns 1.
 * `.env.local` is not required. The container is not part of the Compose project.
 */
async function removeNamedContainer(ctx: CommandContext, name: string): Promise<number> {
  const project = projectFromContext(ctx);
  /** Daemon check. Skipped for `--dry-run`. */
  const docker = await ensureDocker(ctx);
  if (docker !== 0) return docker;
  await loggedRun(ctx.io, ctx.runner, ['docker', 'rm', '-f', name], {
    cwd: project.dir,
    env: definedEnv(ctx.env),
  });
  return 0;
}

/**
 * Remove the shell and console containers, then `docker compose down -v`
 * for the app stack and the install-request stack. Never fetches LocalNet.
 * The app stack's container logs are saved to `logs/` first. `docker rm` errors are ignored.
 * The install-request project has its own volume, which the app stack's `down -v` does not see.
 */
async function cleanDocker(ctx: CommandContext): Promise<number> {
  const project = composeProject(ctx);
  return step(
    ctx.io,
    'Removing containers and volumes',
    'Containers and volumes removed',
    async () => {
      await loggedRun(
        ctx.io,
        ctx.runner,
        ['docker', 'rm', '-f', 'quickstart-daml-shell', 'canton-console'],
        {
          cwd: project.dir,
          env: definedEnv(ctx.env),
        },
      );
      const docker = await ensureDocker(ctx);
      if (docker !== 0) return docker;
      await saveLogs(ctx, project);
      const app = await composeExisting(ctx, project, ['down', '-v', '--remove-orphans']);
      if (app !== 0) return app;
      /** Constraint files belong to the app stack only. */
      return composeReadyExisting(ctx, project, ['down', '-v'], {
        stack: 'install-request',
        constraints: false,
      });
    },
  );
}

/**
 * Remove leftover containers, the project network, and the project volumes.
 * An empty group prints `(none)` and is not an error.
 */
async function cleanSweep(ctx: CommandContext): Promise<number> {
  const project = composeProject(ctx);
  return step(ctx.io, 'Removing leftover Docker state', 'Leftover Docker state removed', () =>
    sweepGroups(ctx, project),
  );
}

/**
 * Remove containers, the project network, and the project volumes.
 * The container logs are saved to `logs/` first.
 * An empty group prints `(none)` and is not an error. The step heading is printed by `cleanSweep`.
 */
async function sweepGroups(ctx: CommandContext, project: Project): Promise<number> {
  /** Network name from `.env`, or `quickstart`. */
  const network = project.settings.dockerNetwork;
  /** Docker matches a label exactly, but a name as a pattern. */
  const projectVolumes = (name: string) => ({
    title: `Removing volumes of project ${name}`,
    list: ['docker', 'volume', 'ls', '-q', '--filter', `label=com.docker.compose.project=${name}`],
    remove: ['docker', 'volume', 'rm'],
  });
  const groups = [
    {
      title: `Removing containers on ${network}`,
      list: ['docker', 'ps', '-aq', '--filter', `network=${network}`],
      remove: ['docker', 'rm', '-f'],
    },
    {
      title: `Removing network ${network}`,
      list: ['docker', 'network', 'ls', '-q', '--filter', `name=^${network}$`],
      remove: ['docker', 'network', 'rm'],
    },
    projectVolumes(composeProjectName(project)),
    projectVolumes(composeProjectName(project, { stack: 'install-request' })),
  ];
  const options = { cwd: project.dir, env: definedEnv(ctx.env) };
  if (ctx.dryRun) {
    for (const group of groups) await loggedRun(ctx.io, ctx.runner, group.list, options);
    return 0;
  }
  const docker = await ensureDocker(ctx);
  if (docker !== 0) return docker;
  await saveLogs(ctx, project);
  for (const group of groups) {
    ctx.io.note(`${paint('bold', group.title)}\n`);
    const ids = await idList(ctx, project.dir, group.list);
    if (ids.length === 0) {
      ctx.io.note(`${aside('(none)')}\n`);
      continue;
    }
    const status = await loggedRun(ctx.io, ctx.runner, [...group.remove, ...ids], options);
    if (status !== 0) return status;
  }
  return 0;
}

/**
 * Run `cmd` and split the output into non-empty lines.
 * A non-zero status throws, because a failed listing should not look like an empty group.
 */
async function idList(ctx: CommandContext, cwd: string, cmd: string[]): Promise<string[]> {
  const result = await ctx.runner.capture(cmd, { cwd, env: definedEnv(ctx.env) });
  if (result.code !== 0) {
    throw new Error(`${cmd.join(' ')} failed (exit ${result.code}).`);
  }
  return result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/**
 * Register the stack commands: start, stop, restart, status, logs, compose, and clean.
 * `logs --capture` and `logs --open` write to `logs/` instead of printing. `clean console` and `clean shell` remove one container.
 */
export function registerStack(program: Command, deps: CommandDeps): void {
  /** A subcommand that already has the shared flags. */
  const sub = (name: string) => deps.addSharedOptions(program.command(name));

  sub('start')
    .description('Build, then start the stack')
    .option('--no-build', 'Start the containers without building first')
    .action(async (_local: unknown, command: Command) => {
      /** True when `--no-build` was set. Commander stores the positive name `build` as false. */
      const noBuild = command.opts<{ build?: boolean }>().build === false;
      await deps.run(command, (ctx) => runStart(ctx, noBuild));
    });

  sub('stop')
    .description('Stop the stack')
    .action(async (_local: unknown, command: Command) => {
      await deps.run(command, runStop);
    });

  sub('restart')
    .description('Restart the stack, or one of backend, frontend, or a service')
    .argument(
      '[target]',
      'backend, frontend, or a Compose service. Service names are checked when the command runs',
    )
    .action(async (target: string | undefined, _local: unknown, command: Command) => {
      await deps.run(command, (ctx) => runRestart(ctx, target));
    });

  sub('status')
    .description('Show the Compose services')
    .action(async (_local: unknown, command: Command) => {
      await deps.run(command, runStatus);
    });

  sub('logs')
    .description('Show service logs')
    .option('-f, --follow', 'Keep streaming logs')
    .option('--capture', 'Copy the logs of every container to logs/ and exit')
    .option('--open', 'Open the logs in lnav, and keep logs/ up to date until it exits')
    .argument('[services...]', 'Services to show. Omit to show all of them')
    .action(async (services: string[], _local: unknown, command: Command) => {
      const follow = command.opts<{ follow?: boolean }>().follow === true;
      const { capture = false, open = false } = command.opts<{
        capture?: boolean;
        open?: boolean;
      }>();
      if ((capture || open) && (follow || services.length > 0 || (capture && open))) {
        throw new CommanderError(
          2,
          'qs.usage',
          '--capture and --open cannot be combined with each other, -f or service names.',
        );
      }
      await deps.run(command, (ctx) => {
        if (open) return runOpenLogs(ctx);
        return capture ? runCapture(ctx) : runLogs(ctx, follow, services);
      });
    });

  sub('compose')
    .description('Run docker compose with the quickstart files')
    .allowUnknownOption()
    .passThroughOptions()
    .argument('[args...]', 'Arguments passed through to docker compose')
    .addHelpText('after', () =>
      [
        '',
        aside('Put qs flags before the compose arguments: qs compose --dry-run config.'),
        aside('Set QS_EXTRA_COMPOSE_FILES or QS_EXTRA_ENV_FILES in .env.local'),
        aside('to append your own files. Separate paths with colons.'),
      ].join('\n'),
    )
    .action(async (args: string[], _local: unknown, command: Command) => {
      await deps.run(command, (ctx) => runCompose(ctx, args));
    });

  sub('clean')
    .description('Remove build output, Compose state, or leftover Docker objects')
    .addArgument(
      new Argument('<target>', 'What to remove').choices([
        'build',
        'docker',
        'sweep',
        'all',
        'console',
        'shell',
      ]),
    )
    .option('--yes', 'Skip the confirmation prompt. Only all asks')
    .addHelpText('after', () => {
      /**
       * One help row. The name is coloured and padded so the details line up.
       */
      const row = (name: string, detail: string) =>
        `${paint('yellow', name.padEnd(8))}${aside(detail)}`;
      return [
        '',
        row('build', 'Gradle output, frontend/dist, and each package .daml/dist'),
        row(
          'docker',
          'App and install-request containers and volumes, plus the shell and console containers',
        ),
        row(
          'sweep',
          'Containers on the project network, that network, and the volumes of the app and install-request projects',
        ),
        row('all', 'build, then docker, then sweep. Asks first unless --yes'),
        row('console', 'The canton-console container, leaving the stack running'),
        row('shell', 'The quickstart-daml-shell container, leaving the stack running'),
      ].join('\n');
    })
    .action(async (target: CleanTarget, _local: unknown, command: Command) => {
      const yes = command.opts<{ yes?: boolean }>().yes === true;
      await deps.run(command, (ctx) => runClean(ctx, target, yes));
    });
}
