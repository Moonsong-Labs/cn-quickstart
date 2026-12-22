// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import {
  type ChildProcess,
  type ExecFileException,
  execFile,
  spawn as spawnChild,
} from 'node:child_process';
import { once } from 'node:events';
import { closeSync, openSync } from 'node:fs';
import { constants } from 'node:os';
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';
import { promisify } from 'node:util';
import { isMissing } from './fs.ts';
import type { PromptIo } from './prompts.ts';
import { paint } from './style.ts';

/** Where a child process runs, and the environment it inherits. */
export type SpawnOptions = {
  cwd: string;
  /** Environment for the child. Undefined values are dropped by the caller. */
  env?: Record<string, string>;
  /** `capture` only: kill the child after this many milliseconds and reject with `ETIMEDOUT`. */
  timeoutMs?: number;
  /** `lines` only: end the child, and with it the iteration, when this aborts. */
  signal?: AbortSignal;
};

/** How long a doctor probe may run before it is reported as timed out. */
export const PROBE_TIMEOUT_MS = 10_000;

/** Text captured from a child that was not attached to the terminal. */
export type Captured = {
  /** Exit status. 127 means the executable could not be found. */
  code: number;
  stdout: string;
  /** Decoded standard error. `java -version` writes its version here. */
  stderr: string;
};

/** A child that keeps running after `background` resolves. `stop` kills it. */
export type BackgroundChild = {
  /** Kill the child. A second call does nothing harmful. */
  stop(): void;
  /** Resolves to the child status once it exits, also after `stop`. Never rejects. */
  exited: Promise<number>;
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
  /**
   * Stream stdout one line at a time. The child is killed when iteration stops.
   * Ctrl-C does not reach it.
   */
  lines(cmd: string[], opts: SpawnOptions): AsyncIterable<string>;
  /**
   * Start `cmd` and append both streams to `opts.output`. Resolves once the child runs,
   * and rejects with the spawn error. Does not wait for the child to exit.
   * Ctrl-C does not reach the child, so the caller must stop it.
   */
  background(cmd: string[], opts: BackgroundOptions): Promise<BackgroundChild>;
};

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
 */
export function definedEnv(env: Record<string, string | undefined>): Record<string, string> {
  const copy: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) copy[key] = value;
  }
  return copy;
}

/**
 * Start `cmd` and wait until it is running.
 * Rejects with the spawn error, ENOENT for a missing executable, as the child never ran.
 * A child without the terminal gets its own process group, so a Ctrl-C typed into the program that
 * holds the terminal does not end it.
 */
async function started(
  cmd: string[],
  opts: SpawnOptions,
  stdio: 'inherit' | ['ignore', 'pipe' | 'inherit' | number, 'pipe' | 'inherit' | number],
): Promise<ChildProcess> {
  const [file = '', ...args] = cmd;
  const detached = stdio !== 'inherit';
  const child = spawnChild(file, args, { cwd: opts.cwd, env: opts.env, stdio, detached });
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

/**
 * Run `cmd` with the terminal attached and resolve to `shellStatus`.
 * ENOENT becomes status 127 so callers can report a missing tool.
 */
async function runAttached(cmd: string[], opts: SpawnOptions): Promise<number> {
  /** Swallow SIGINT while the child runs, so qs waits for it to stop. The terminal still delivers it to the child. */
  const ignore = () => {};
  process.on('SIGINT', ignore);
  try {
    return await closed(await started(cmd, opts, 'inherit'));
  } catch (error) {
    if (isMissing(error)) return 127;
    throw error;
  } finally {
    process.off('SIGINT', ignore);
  }
}

const execFileText = promisify(execFile);

/**
 * Run `cmd` and collect both streams. Stdin is closed, so a child that reads it sees end of input.
 * ENOENT becomes status 127. A child killed by a signal gives `shellStatus`.
 * Past `timeoutMs` the child gets SIGKILL and this rejects with code `ETIMEDOUT`.
 * Any other spawn error, such as EACCES, is rethrown.
 */
async function captureText(cmd: string[], opts: SpawnOptions): Promise<Captured> {
  const [file = '', ...args] = cmd;
  const pending = execFileText(file, args, {
    cwd: opts.cwd,
    env: opts.env,
    encoding: 'utf8',
    maxBuffer: Number.POSITIVE_INFINITY,
    timeout: opts.timeoutMs ?? 0,
    /** SIGKILL, so a child that ignores or handles SIGTERM cannot outlive the timeout or exit 0. */
    killSignal: 'SIGKILL',
  });
  pending.child.stdin?.end();
  try {
    return { code: 0, ...(await pending) };
  } catch (error) {
    const failed = error as ExecFileException & { stdout?: string; stderr?: string };
    const output = { stdout: failed.stdout ?? '', stderr: failed.stderr ?? '' };
    if (failed.killed === true && opts.timeoutMs !== undefined) {
      const seconds = Math.round(opts.timeoutMs / 1000);
      throw Object.assign(new Error(`${file} timed out after ${seconds}s`), { code: 'ETIMEDOUT' });
    }
    if (typeof failed.code === 'number') return { code: failed.code, ...output };
    if (failed.signal) return { code: shellStatus(null, failed.signal), ...output };
    if (isMissing(error)) return { code: 127, stdout: '', stderr: '' };
    throw error;
  }
}

/**
 * Yield stdout of `cmd` one line at a time, without the line ending.
 * Stderr stays on the terminal. The child is killed when the caller stops reading.
 */
async function* readLines(cmd: string[], opts: SpawnOptions): AsyncIterable<string> {
  const child = await started(cmd, opts, ['ignore', 'pipe', 'inherit']);
  const status = closed(child);
  /** Ends the stream, which ends the loop below. */
  const end = () => child.kill();
  opts.signal?.addEventListener('abort', end);
  if (opts.signal?.aborted) end();
  /** `crlfDelay` treats CR LF as one line ending. */
  const lines = createInterface({
    input: child.stdout as Readable,
    crlfDelay: Number.POSITIVE_INFINITY,
  });
  try {
    yield* lines;
  } finally {
    opts.signal?.removeEventListener('abort', end);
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
    const child = await started(cmd, opts, ['ignore', output, output]);
    return {
      /** Send SIGTERM to the child. */
      stop() {
        child.kill();
      },
      exited: closed(child).catch(() => 1),
    };
  } finally {
    closeSync(output);
  }
}

/** Runner that executes commands. `run` inherits the terminal. `capture` collects both streams. */
export function realRunner(): Runner {
  return {
    run(cmd, opts) {
      return runAttached(cmd, opts);
    },
    capture(cmd, opts) {
      return captureText(cmd, opts);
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
    background() {
      return Promise.resolve({ stop() {}, exited: Promise.resolve(0) });
    },
  };
}

/**
 * Choose the runner for this invocation.
 * An injected runner wins, including under `--dry-run`, so tests stay in control.
 */
export function selectRunner(dryRun: boolean, injected?: Runner): Runner {
  if (injected) return injected;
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
