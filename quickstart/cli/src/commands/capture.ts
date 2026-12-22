// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { composeProjectName } from '../lib/compose.ts';
import type { CommandContext } from '../lib/context.ts';
import { ensureDocker } from '../lib/docker.ts';
import { type BackgroundChild, definedEnv } from '../lib/exec.ts';
import { type Project, projectFromContext } from '../lib/project.ts';
import { aside, bad } from '../lib/style.ts';

/** Containers that log JSON in Canton's format, except with the Java backend. */
const JSON_LOGS = /^(canton|splice|backend-service|pqs-.+)$/;

/** Label Compose puts on every container it creates, with the project name. */
const PROJECT_LABEL = 'com.docker.compose.project';

/** A container of the stack, running or stopped. */
type Container = { id: string; name: string };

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
  ctx.io.note(`${aside(`Saved ${saved} container logs to logs/`)}\n`);
  return 0;
}
