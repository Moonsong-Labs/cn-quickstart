// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { CommandContext } from '../src/lib/context.ts';
import type { Runner } from '../src/lib/exec.ts';
import { scriptedIo } from './io.ts';

function finishedChild(): ReturnType<Runner['background']> {
  return Promise.resolve({ stop() {}, exited: Promise.resolve(0) });
}

/** One recorded spawn, in the order the command issued it. */
export type Call = {
  /** Executable and arguments. */
  cmd: string[];
  /** Working directory the command requested. */
  cwd: string;
  /** Environment the command requested, when the caller passed one. */
  env?: Record<string, string | undefined>;
};

/** A scripted `capture` result. Omitted fields are an empty string or status 0. */
type Scripted = {
  code?: number;
  stdout?: string;
  stderr?: string;
};

/**
 * A runner that records every call and never spawns.
 * `capture` replies come from `script` in order. Further captures succeed with empty output.
 * `run` gives the status of an attached command, 0 by default. `events` are the lines of a stream.
 */
export function fakeRunner(
  script: readonly Scripted[] = [],
  run: (cmd: string[]) => number | Promise<number> = () => 0,
  events: readonly string[] = [],
): {
  runner: Runner;
  /** Every `run`, `capture`, `lines`, and `background`, in call order. */
  calls: Call[];
} {
  const calls: Call[] = [];
  let captureAt = 0;
  return {
    calls,
    runner: {
      async run(cmd, opts) {
        calls.push({ cmd, cwd: opts.cwd, ...(opts.env !== undefined ? { env: opts.env } : {}) });
        return run(cmd);
      },
      capture(cmd, opts) {
        calls.push({ cmd, cwd: opts.cwd, ...(opts.env !== undefined ? { env: opts.env } : {}) });
        const next = script[captureAt] ?? {};
        captureAt += 1;
        return Promise.resolve({
          code: next.code ?? 0,
          stdout: next.stdout ?? '',
          stderr: next.stderr ?? '',
        });
      },
      lines(cmd, opts) {
        calls.push({ cmd, cwd: opts.cwd, ...(opts.env !== undefined ? { env: opts.env } : {}) });
        return (async function* scripted() {
          for (const line of events) yield line;
        })();
      },
      background(cmd, opts) {
        calls.push({ cmd, cwd: opts.cwd, ...(opts.env !== undefined ? { env: opts.env } : {}) });
        return finishedChild();
      },
    },
  };
}

/** `run` of a LocalNet fetch: `git checkout` fills the sparse checkout. Every command succeeds. */
export async function checkoutLocalnet(cmd: string[]): Promise<number> {
  const [, , tmp = '', subcommand] = cmd;
  if (subcommand === 'checkout') {
    const source = join(tmp, 'cluster/compose/localnet');
    await mkdir(source, { recursive: true });
    await writeFile(join(source, 'compose.yaml'), 'services: {}\n');
  }
  return 0;
}

/** Context for a real run in the checkout `dir`, with an empty environment and no answers. */
export function testContext(dir: string, overrides: Partial<CommandContext> = {}): CommandContext {
  return {
    io: scriptedIo([]).io,
    env: {},
    cwd: dir,
    cliDir: dir,
    dryRun: false,
    project: dir,
    runner: fakeRunner().runner,
    ...overrides,
  };
}
