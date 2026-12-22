// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { mkdir, readdir, rm } from 'node:fs/promises';
import { constants } from 'node:os';
import { join, relative } from 'node:path';
import { composeProjectName } from '../lib/compose.ts';
import type { CommandContext } from '../lib/context.ts';
import { ensureDocker } from '../lib/docker.ts';
import { type BackgroundChild, definedEnv, formatCommand } from '../lib/exec.ts';
import { isMissing } from '../lib/fs.ts';
import { checkLnav, LNAV_DOWNLOADS } from '../lib/lnav.ts';
import { type Project, projectFromContext } from '../lib/project.ts';
import { aside, bad, paint } from '../lib/style.ts';

/** Containers that log JSON in Canton's format, except with the Java backend. */
const JSON_LOGS = /^(canton|splice|backend-service|pqs-.+)$/;

/** Label Compose puts on every container it creates, with the project name. */
const PROJECT_LABEL = 'com.docker.compose.project';

/** A container of the stack, running or stopped. */
type Container = { id: string; name: string };

/** A container event from `docker events`. */
type ContainerEvent = Container & {
  /** Unix time in seconds with a fraction, in the form `docker logs --since` takes. */
  time: string;
  action: string;
};

/**
 * File name for a container's log. JSON logs get `.clog`, which is the suffix lnav's Canton format
 * accepts. Every other container gets `.log`.
 */
export function logFileName(name: string): string {
  return `${name}${JSON_LOGS.test(name) ? '.clog' : '.log'}`;
}

/** `logs/` in the checkout. Git ignores it. */
function logsDirectory(project: Project): string {
  return join(project.dir, 'logs');
}

/**
 * Names of the two Compose projects that `logs/` covers: the app stack, and LocalNet alone.
 * Their containers share names, so only one of them can run at a time.
 */
function projectNames(project: Project): string[] {
  return [composeProjectName(project), composeProjectName(project, { stack: 'localnet' })];
}

/** Lists the stack's containers, including stopped ones. Returns none when Docker cannot be asked. */
async function stackContainers(ctx: CommandContext, project: Project): Promise<Container[]> {
  const listed = await ctx.runner.capture(
    [
      'docker',
      'ps',
      '-a',
      '--filter',
      `label=${PROJECT_LABEL}`,
      '--format',
      `{{.Label "${PROJECT_LABEL}"}} {{.ID}} {{.Names}}`,
    ],
    { cwd: project.dir, env: definedEnv(ctx.env) },
  );
  const names = projectNames(project);
  return listed.stdout.split(/\r?\n/).flatMap((line) => {
    const [owner = '', id = '', name = ''] = line.trim().split(' ');
    return names.includes(owner) && name.length > 0 ? [{ id, name }] : [];
  });
}

/** Creates `dir` when it is missing, and deletes the logs in it. Other files are kept. */
async function clearLogs(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  const logs = (await readdir(dir)).filter((name) => /\.c?log$/.test(name));
  await Promise.all(logs.map((name) => rm(join(dir, name), { recursive: true, force: true })));
}

/** Appends the output of `docker logs <args>` to the container's file. */
function writeLog(
  ctx: CommandContext,
  project: Project,
  name: string,
  args: string[],
): Promise<BackgroundChild> {
  return ctx.runner.background(['docker', 'logs', ...args], {
    cwd: project.dir,
    env: definedEnv(ctx.env),
    output: join(logsDirectory(project), logFileName(name)),
  });
}

/**
 * Replaces the logs in `logs/` with what Docker holds for each container, and returns how many it
 * wrote. Without containers it returns 0 and keeps the logs of the last stack.
 */
async function copyLogs(ctx: CommandContext, project: Project): Promise<number> {
  const containers = await stackContainers(ctx, project);
  if (containers.length === 0) return 0;
  await clearLogs(logsDirectory(project));
  const copies = await Promise.all(
    containers.map(({ id, name }) => writeLog(ctx, project, name, [id])),
  );
  await Promise.all(copies.map((copy) => copy.exited));
  return containers.length;
}

/**
 * Copies the container logs to `logs/` for a command that has other work to do, such as `qs stop`,
 * which deletes the containers and their logs with them. A failure prints a warning and never fails
 * the command. `--dry-run` copies nothing.
 */
export async function saveLogs(ctx: CommandContext, project: Project): Promise<void> {
  if (ctx.dryRun) return;
  try {
    const saved = await copyLogs(ctx, project);
    if (saved > 0) ctx.io.note(`${aside(`Saved ${saved} container logs to logs/`)}\n`);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    ctx.io.note(`${aside(`Could not save the container logs: ${reason}`)}\n`);
  }
}

/**
 * `qs logs --capture`: copies the container logs to `logs/` and exits.
 * Returns 1 when there are no containers. Does not need `.env.local`.
 */
export async function runCapture(ctx: CommandContext): Promise<number> {
  const project = projectFromContext(ctx);
  const docker = await ensureDocker(ctx);
  if (docker !== 0) return docker;
  if (ctx.dryRun) {
    ctx.io.note(`${aside('Would copy the container logs to logs/')}\n`);
    return 0;
  }
  const saved = await copyLogs(ctx, project);
  if (saved === 0) {
    ctx.io.note(`${bad('There are no containers to read logs from.')}\n`);
    return 1;
  }
  ctx.io.note(
    `${aside(`Saved ${saved} container logs to logs/. Open them with qs logs --open`)}\n`,
  );
  return 0;
}

/** True when `logs/` holds at least one log. */
async function hasLogs(project: Project): Promise<boolean> {
  try {
    return (await readdir(logsDirectory(project))).some((name) => /\.c?log$/.test(name));
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

/**
 * Parses one `docker events` line of `project id name timeNano action`.
 * Returns undefined when the container belongs to neither of `projects`.
 */
export function parseEvent(line: string, projects: string[]): ContainerEvent | undefined {
  const [, owner = '', id = '', name = '', nanos = '', action = ''] =
    /^(\S+) (\S+) (\S+) (\d+) (\S+)$/.exec(line.trim()) ?? [];
  if (!projects.includes(owner)) return undefined;
  return { id, name, action, time: `${nanos.slice(0, -9)}.${nanos.slice(-9)}` };
}

/**
 * Keeps `logs/` up to date until it is stopped: follows the containers that exist, then every
 * container that starts later. A container that restarts, or is replaced, continues in the same
 * file. Returns `stop`, which ends every child process.
 */
async function followLogs(ctx: CommandContext, project: Project, containers: Container[]) {
  await clearLogs(logsDirectory(project));
  const followers = await Promise.all(
    containers.map(({ id, name }) => writeLog(ctx, project, name, ['-f', id])),
  );
  /** When each known container last stopped. A restart is followed from then, so no line repeats. */
  const stoppedAt = new Map<string, string>();
  const ending = new AbortController();
  const projects = projectNames(project);

  /** Reads events until `ending` aborts. */
  const watch = async () => {
    const events = ctx.runner.lines(
      [
        'docker',
        'events',
        ...['type=container', 'event=start', 'event=die', `label=${PROJECT_LABEL}`].flatMap(
          (filter) => ['--filter', filter],
        ),
        '--format',
        `{{index .Actor.Attributes "${PROJECT_LABEL}"}} {{.Actor.ID}} {{.Actor.Attributes.name}} {{.TimeNano}} {{.Action}}`,
      ],
      { cwd: project.dir, env: definedEnv(ctx.env), signal: ending.signal },
    );
    for await (const line of events) {
      const event = parseEvent(line, projects);
      if (event === undefined) continue;
      if (event.action === 'die') {
        stoppedAt.set(event.id, event.time);
        continue;
      }
      const since = stoppedAt.get(event.id);
      const args = ['-f', ...(since === undefined ? [] : ['--since', since]), event.id];
      const follower = await writeLog(ctx, project, event.name, args);
      followers.push(follower);
      if (ending.signal.aborted) follower.stop();
    }
  };
  /** Without events, the containers that already exist are still followed. */
  const watching = watch().catch(() => {});

  return {
    stop() {
      ending.abort();
      for (const follower of followers) follower.stop();
      return watching;
    },
  };
}

/**
 * `qs logs --open`: opens `logs/` in lnav with the formats and views in `config/lnav`, and keeps the
 * files up to date until lnav exits. Without containers it opens the logs of the last stack.
 * Returns lnav's status, or 1 when lnav is missing or too old, or there is nothing to open.
 * Does not need `.env.local`.
 */
export async function runOpenLogs(ctx: CommandContext): Promise<number> {
  const project = projectFromContext(ctx);
  /** `UTC` because Keycloak, nginx and PostgreSQL log UTC times that do not say so. */
  const env = { ...definedEnv(ctx.env), TZ: 'UTC' };
  const cmd = [
    'lnav',
    '-I',
    'config/lnav',
    '-c',
    '|qs-view',
    '-c',
    ':goto 100%',
    relative(project.dir, logsDirectory(project)),
  ];
  const command = `${paint('dim', `$ TZ=UTC ${formatCommand(cmd)}`)}\n`;
  if (ctx.dryRun) {
    ctx.io.note(command);
    return 0;
  }
  const lnav = await ctx.runner.capture(['lnav', '-V'], { cwd: project.dir, env });
  const problem = lnav.code === 0 ? checkLnav(lnav.stdout).problem : 'not found on PATH';
  if (problem !== undefined) {
    ctx.io.note(`${bad(`lnav: ${problem}.`)}\n`);
    ctx.io.note(`${aside(`Install it from ${LNAV_DOWNLOADS}, or read the files in logs/`)}\n`);
    return 1;
  }
  const containers = await stackContainers(ctx, project);
  if (containers.length === 0 && !(await hasLogs(project))) {
    ctx.io.note(`${bad('There are no logs yet. Start the stack first.')}\n`);
    return 1;
  }
  ctx.io.note(command);
  if (containers.length === 0) return ctx.runner.run(cmd, { cwd: project.dir, env });

  const following = await followLogs(ctx, project, containers);
  /** Stops the children before a signal ends qs, because they would outlive it. */
  const onSignal = (signal: NodeJS.Signals) => {
    void following.stop();
    process.exit(128 + constants.signals[signal]);
  };
  process.on('SIGTERM', onSignal);
  process.on('SIGHUP', onSignal);
  try {
    return await ctx.runner.run(cmd, { cwd: project.dir, env });
  } finally {
    process.off('SIGTERM', onSignal);
    process.off('SIGHUP', onSignal);
    await following.stop();
  }
}
