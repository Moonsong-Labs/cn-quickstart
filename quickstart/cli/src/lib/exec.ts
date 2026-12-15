// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { type ChildProcess, spawn as spawnChild } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, openSync } from 'node:fs';
import { constants } from 'node:os';
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';
import type { PromptIo } from './prompts.ts';
import { paint } from './style.ts';

/** Where a child process runs, and the environment it inherits. */
export type SpawnOptions = {
  /** Working directory. Relative paths in the command are resolved from here. */
  cwd: string;
  /** Environment for the child. Undefined values are dropped by the caller. */
  env?: Record<string, string>;
};

/** Text captured from a child that was not attached to the terminal. */
export type Captured = {
  /** Exit status. 127 means the executable could not be found. */
  code: number;
  /** Decoded standard output. Empty when the process wrote nothing. */
  stdout: string;
  /** Decoded standard error. `java -version` writes its version here. */
  stderr: string;
};

/** A child that keeps running after `background` resolves. `stop` kills it. */
export type BackgroundChild = {
  /** Kill the child. A second call does nothing harmful. */
  stop(): void;
};

/** Where a background child appends its combined output. */
export type BackgroundOptions = SpawnOptions & {
  /** File opened in append mode for both stdout and stderr. Created if missing. */
  output: string;
};

/**
 * Runs host commands. Tests replace it. `--dry-run` replaces `run` only,
 * so read-only probes such as `docker version` still execute.
 */
export type Runner = {
  /**
   * Run `cmd` with the terminal attached. Resolves to the child status.
   * A signal that kills the child gives 128 plus the signal number, as in a shell.
   */
  run(cmd: string[], opts: SpawnOptions): Promise<number>;
  /** Run `cmd` and collect both streams. Does not attach them to the terminal. */
  capture(cmd: string[], opts: SpawnOptions): Promise<Captured>;
  /** Stream stdout one line at a time. The child is killed when iteration stops. */
  lines(cmd: string[], opts: SpawnOptions): AsyncIterable<string>;
  /**
   * Start `cmd` and append both streams to `opts.output`. Resolves once the child runs,
   * and rejects with the spawn error. Does not wait for the child to exit.
   */
  background(cmd: string[], opts: BackgroundOptions): Promise<BackgroundChild>;
};

/** Characters that need quoting before a command is shown in a shell. */
const SHELL_META = /[\s'"$`|&;<>(){}[\]!*?\\]/;

/**
 * Join `cmd` as one shell-safe line.
 * Arguments with spaces or shell metacharacters are wrapped in single quotes.
 */
export function formatCommand(cmd: readonly string[]): string {
  return cmd
    .map((arg) => (SHELL_META.test(arg) ? `'${arg.replaceAll("'", "'\\''")}'` : arg))
    .join(' ');
}

/**
 * Copy `env`, dropping undefined values, so it can be passed to a child process.
 * Keys set to undefined are removed rather than passed as the string "undefined".
 */
export function definedEnv(env: Record<string, string | undefined>): Record<string, string> {
  /** Child environment. Only keys with a string value are copied. */
  const copy: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) copy[key] = value;
  }
  return copy;
}

/** True when `error` is an ENOENT, a missing path or executable. */
export function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

/**
 * Start `cmd` and wait until it is running.
 * Rejects with the spawn error, ENOENT for a missing executable, as the child never ran.
 */
async function started(
  cmd: string[],
  opts: SpawnOptions,
  stdio: 'inherit' | ['ignore', 'pipe' | 'inherit' | number, 'pipe' | 'inherit' | number],
): Promise<ChildProcess> {
  const [file = '', ...args] = cmd;
  const child = spawnChild(file, args, { cwd: opts.cwd, env: opts.env, stdio });
  await once(child, 'spawn');
  return child;
}

/**
 * Status of a finished child as a shell reports it: the exit code, or 128 plus the signal number.
 * `util.convertProcessSignalToExitCode` does the same, but only from Node.js 24.14.
 */
function shellStatus(code: number | null, signal: NodeJS.Signals | null): number {
  if (signal !== null) return 128 + constants.signals[signal];
  return code ?? 1;
}

/** Status once the child and its streams close, from `shellStatus`. */
function closed(child: ChildProcess): Promise<number> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(shellStatus(child.exitCode, child.signalCode));
  }
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code: number | null, signal: NodeJS.Signals | null) =>
      resolve(shellStatus(code, signal)),
    );
  });
}

/** Decoded text of `stream` until it ends. */
async function readAll(stream: Readable | null): Promise<string> {
  if (stream === null) return '';
  stream.setEncoding('utf8');
  let text = '';
  for await (const chunk of stream) text += chunk;
  return text;
}

/**
 * Spawn `cmd`. `pipe` collects the streams; otherwise they are the terminal's.
 * ENOENT becomes status 127 so callers can report a missing tool.
 */
async function spawn(cmd: string[], opts: SpawnOptions, pipe: boolean): Promise<Captured> {
  /** Swallow SIGINT here. The terminal still delivers it to the child. */
  const ignore = () => {};
  process.on('SIGINT', ignore);
  try {
    /** Child process. SIGINT is ignored in this process so the child receives it. */
    const child = await started(cmd, opts, pipe ? ['ignore', 'pipe', 'pipe'] : 'inherit');
    /** Collected streams and status. Read in parallel so a full pipe cannot stall the child. */
    const [stdout, stderr, code] = await Promise.all([
      readAll(pipe ? child.stdout : null),
      readAll(pipe ? child.stderr : null),
      closed(child),
    ]);
    return { code, stdout, stderr };
  } catch (error) {
    /** Spawn ENOENT means the executable is missing, which is reported as status 127. */
    if (isMissing(error)) return { code: 127, stdout: '', stderr: '' };
    throw error;
  } finally {
    process.off('SIGINT', ignore);
  }
}

/**
 * Yield stdout of `cmd` one line at a time, without the line ending.
 * Stderr stays on the terminal. The child is killed when the caller stops reading.
 */
async function* readLines(cmd: string[], opts: SpawnOptions): AsyncIterable<string> {
  /** Events child. Its stdout is split into lines as it arrives. */
  const child = await started(cmd, opts, ['ignore', 'pipe', 'inherit']);
  /** Status of the child, read in `finally` after the kill. */
  const status = closed(child);
  /** Line splitter. `crlfDelay` treats CR LF as one line ending. */
  const lines = createInterface({
    input: child.stdout as Readable,
    crlfDelay: Number.POSITIVE_INFINITY,
  });
  try {
    yield* lines;
  } finally {
    lines.close();
    child.kill();
    await status;
  }
}

/**
 * Start `cmd` with both streams appended to `opts.output`.
 * Rejects with the spawn error, ENOENT for a missing executable.
 */
async function spawnBackground(cmd: string[], opts: BackgroundOptions): Promise<BackgroundChild> {
  /** Append descriptor shared by both streams, matching `>> file 2>&1`. The child keeps its own copy. */
  const output = openSync(opts.output, 'a');
  try {
    /** Detached from the terminal. Killing it is `stop`. */
    const child = await started(cmd, opts, ['ignore', output, output]);
    return {
      /** Send SIGTERM to the child. */
      stop() {
        child.kill();
      },
    };
  } finally {
    closeSync(output);
  }
}

/** Runner that executes commands. `run` inherits the terminal. `capture` collects both streams. */
export function realRunner(): Runner {
  return {
    run(cmd, opts) {
      return spawn(cmd, opts, false).then((result) => result.code);
    },
    capture(cmd, opts) {
      return spawn(cmd, opts, true);
    },
    lines(cmd, opts) {
      return readLines(cmd, opts);
    },
    background(cmd, opts) {
      return spawnBackground(cmd, opts);
    },
  };
}

/**
 * Runner used for `--dry-run`. `run`, `lines`, and `background` do not spawn.
 * `capture` still uses `real`, so version probes keep working.
 * The caller prints the command it would have run.
 */
export function dryRunRunner(real: Pick<Runner, 'capture'>): Runner {
  return {
    run() {
      return Promise.resolve(0);
    },
    capture(cmd, opts) {
      return real.capture(cmd, opts);
    },
    lines() {
      return (async function* empty() {})();
    },
    /** Start nothing, and resolve to a child whose `stop` does nothing. */
    background() {
      return Promise.resolve({ stop() {} });
    },
  };
}

/**
 * Choose the runner for this invocation.
 * An injected runner wins, including under `--dry-run`, so tests stay in control.
 */
export function selectRunner(dryRun: boolean, injected?: Runner): Runner {
  if (injected) return injected;
  /** Live runner. Reused as the capture half of a dry run. */
  const real = realRunner();
  return dryRun ? dryRunRunner(real) : real;
}

/**
 * Print `cmd` in dim text, then run it.
 * Dry-run prints the same line and the runner returns without spawning.
 */
export async function loggedRun(
  io: PromptIo,
  runner: Runner,
  cmd: string[],
  opts: SpawnOptions,
): Promise<number> {
  io.note(`${paint('dim', `$ ${formatCommand(cmd)}`)}\n`);
  return runner.run(cmd, opts);
}
