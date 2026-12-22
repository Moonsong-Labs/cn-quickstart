// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { Argument, type Command } from 'commander';
import { type ComposeCall, composeExisting, composeFetched } from '../lib/compose.ts';
import type { CommandContext } from '../lib/context.ts';
import { ensureDocker } from '../lib/docker.ts';
import { projectFromContext } from '../lib/project.ts';
import type { CommandDeps } from '../lib/register.ts';
import { saveLogs } from './capture.ts';

/** What `qs localnet` does to the LocalNet-only stack. */
export type LocalnetAction = 'start' | 'stop' | 'clean' | 'status';

/** Compose arguments for each action. Only `start` creates containers. */
const ACTIONS: Record<LocalnetAction, string[]> = {
  start: ['up', '-d'],
  stop: ['down'],
  clean: ['down', '-v'],
  status: ['ps'],
};

const LOCALNET: ComposeCall = { stack: 'localnet' };

/**
 * Run `action` on Splice LocalNet alone, without the Quickstart application.
 * Settings such as `LOCALNET_DIR` and `MODULES_DIR` come from the environment, `.env` and
 * `.env.local`, as for every other command. `.env.local` is not required, so this works before `qs setup`.
 * `start` fetches LocalNet first when it is missing or stale. `stop`, `clean` and `status` never fetch;
 * without the LocalNet files they act on the containers by project name.
 * The container logs are saved to `logs/` once `start` ends, and before `stop` and `clean`.
 * A stopped daemon returns 1 before anything is fetched. `--dry-run` skips the daemon check.
 */
export async function runLocalnet(ctx: CommandContext, action: LocalnetAction): Promise<number> {
  const project = projectFromContext(ctx);
  const docker = await ensureDocker(ctx);
  if (docker !== 0) return docker;
  if (action === 'start') {
    const status = await composeFetched(ctx, project, ACTIONS.start, LOCALNET);
    await saveLogs(ctx, project);
    return status;
  }
  if (action !== 'status') await saveLogs(ctx, project);
  return composeExisting(ctx, project, ACTIONS[action], LOCALNET);
}

/** Register `qs localnet <action>`. */
export function registerLocalnet(program: Command, deps: CommandDeps): void {
  deps
    .addSharedOptions(program.command('localnet'))
    .description('Start, stop, clean, or show Splice LocalNet without the application')
    .addArgument(
      new Argument('<action>', 'What to do').choices(['start', 'stop', 'clean', 'status']),
    )
    .action(async (action: LocalnetAction, _local: unknown, command: Command) => {
      await deps.run(command, (ctx) => runLocalnet(ctx, action));
    });
}
