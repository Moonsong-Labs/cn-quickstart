// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import type { Command } from 'commander';
import { Argument } from 'commander';
import type { CommandContext } from '../lib/context.ts';
import { loggedRun } from '../lib/exec.ts';
import type { CommandDeps } from '../lib/register.ts';
import { step } from '../lib/step.ts';
import { aside, paint } from '../lib/style.ts';

/** Browser targets, in the order `qs open` lists them. The key is the `qs open` argument. */
export const OPEN_TARGETS = {
  app: 'http://app-provider.localhost:3000',
  'app-user-wallet': 'http://wallet.localhost:2000',
  'sv-wallet': 'http://wallet.localhost:4000',
  sv: 'http://sv.localhost:4000',
  scan: 'http://scan.localhost:4000',
  swagger: 'http://localhost:9090',
};

type OpenName = keyof typeof OPEN_TARGETS;

/**
 * Open `name` in the browser, or list every target when `name` is omitted.
 * macOS uses `open`. Linux uses `xdg-open`. Anything else prints the URL.
 * A missing opener also prints the URL instead of failing.
 */
export async function runOpen(ctx: CommandContext, name?: OpenName): Promise<number> {
  if (name === undefined) {
    ctx.io.note(`${paint('bold', 'Quickstart UIs')}\n\n`);
    for (const [key, url] of Object.entries(OPEN_TARGETS)) {
      ctx.io.note(`${aside(`${key.padEnd(16)} ${url}`)}\n`);
    }
    return 0;
  }
  const url = OPEN_TARGETS[name];
  const opener =
    process.platform === 'darwin' ? 'open' : process.platform === 'linux' ? 'xdg-open' : null;
  if (opener === null) {
    ctx.io.note(`${url}\n`);
    return 0;
  }
  return step(ctx.io, `Opening ${name}`, `Opened ${name}`, async () => {
    /** Opener status. A missing command falls back to printing the URL. */
    const status = await loggedRun(ctx.io, ctx.runner, [opener, url], {
      cwd: ctx.cwd,
      env: ctx.env,
    });
    if (status === 127) {
      ctx.io.note(`${url}\n`);
      return 0;
    }
    return status;
  });
}

/**
 * Register `qs open`.
 * An omitted name lists the UIs instead of opening one.
 */
export function registerOpen(program: Command, deps: CommandDeps): void {
  deps
    .addSharedOptions(program.command('open'))
    .description('Open a Quickstart UI in the browser')
    .addArgument(new Argument('[name]', 'UI to open').choices(Object.keys(OPEN_TARGETS)))
    .action(async (name: OpenName | undefined, _local: unknown, command: Command) => {
      await deps.run(command, (ctx) => runOpen(ctx, name));
    });
}
