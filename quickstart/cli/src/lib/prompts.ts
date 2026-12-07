// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { createInterface, type Interface } from 'node:readline';
import { ExitError } from './exit.ts';
import { askMark, bad, paint, warn } from './style.ts';

/**
 * Terminal used by prompts. Tests supply a scripted implementation; the real process uses stdin and stdout.
 */
export type PromptIo = {
  /**
   * Write prompt text exactly. Does not add a newline of its own.
   * The real terminal throws `ExitError` with status 141 when an earlier write failed
   * because the reader of stdout has gone.
   */
  write(text: string): void;
  /**
   * Progress and check results. The real terminal writes these to stderr,
   * so a command's stdout stays usable in a pipe.
   */
  note(text: string): void;
  /**
   * Next answer without its line terminator.
   * Null means end of input. Callers abort on null instead of asking again.
   * The real terminal rejects with `ExitError` 141 when a write to stdout fails with EPIPE during the wait.
   */
  readLine(): Promise<string | null>;
};

/**
 * Thrown when a prompt needs another answer and `readLine` returns null.
 * Stops the CLI instead of looping, which the old Gradle task did on EOF.
 */
export class EndOfInputError extends Error {
  /** Sets a stable name and the message written by the CLI on exit 1. */
  constructor() {
    super('End of input while reading an answer.');
    this.name = 'EndOfInputError';
  }
}

/**
 * Move to the next line after an answer when stdin is not a terminal.
 * A terminal already does this when the user presses enter. A pipe does not,
 * so the next line would continue on the end of the prompt.
 */
function finishAnswer(io: PromptIo) {
  if (process.stdin.isTTY !== true) io.write('\n');
}

/** Lower-cased tokens that mean yes. Comparison happens after trim. Empty input is not in this set. */
const YES = new Set(['y', 'yes', 'true', 't', '1']);

/** Lower-cased tokens that mean no. Anything outside `YES` and `NO` is rejected and re-asked. */
const NO = new Set(['n', 'no', 'false', 'f', '0']);

/**
 * Ask a yes/no question until the answer is recognised.
 * Empty input returns `defaultYes`. The prompt shows `Y/n` when the default is yes and `y/N` when it is no.
 * Unrecognised input prints `Enter yes or no.` and asks again. End of input throws `EndOfInputError`.
 */
export async function askYesNo(
  io: PromptIo,
  prompt: string,
  defaultYes: boolean,
): Promise<boolean> {
  /** Hint printed in parentheses. The capital letter is the default. */
  const optionsText = defaultYes ? 'Y/n' : 'y/N';
  for (;;) {
    io.write(`${askMark()} ${prompt} ${paint('dim', `(${optionsText})`)} `);
    /** Raw answer, or null when the input stream has closed. */
    const input = await io.readLine();
    finishAnswer(io);
    if (input === null) throw new EndOfInputError();
    /** Answer with surrounding whitespace removed. Empty takes the default. */
    const trimmed = input.trim();
    if (trimmed.length === 0) return defaultYes;
    /** Case-folded answer, matched against `YES` and `NO`. */
    const answer = trimmed.toLowerCase();
    if (YES.has(answer)) return true;
    if (NO.has(answer)) return false;
    io.write(`${bad('Enter yes or no.')}\n`);
  }
}

/**
 * Ask for a free-text value until `validate` accepts it.
 * A non-empty `defaultValue` is shown in brackets and used when the answer is empty.
 * An empty answer with no default prints `emptyMessage` and asks again.
 * `validate` returns an error string to print, or null to accept the candidate.
 * End of input throws `EndOfInputError`.
 */
export async function askText(
  io: PromptIo,
  prompt: string,
  options: {
    /** Value used for an empty answer. An empty string means there is no default. */
    defaultValue: string;
    /** Printed when the answer and the default are both empty. */
    emptyMessage: string;
    /** Null accepts the candidate. A string is printed and the question is asked again. */
    validate: (value: string) => string | null;
  },
): Promise<string> {
  /** Prompt text, with `[default]` appended only when a default exists. */
  const shown = options.defaultValue.length > 0 ? `${prompt} [${options.defaultValue}]` : prompt;
  for (;;) {
    io.write(`${askMark()} ${shown} `);
    /** Raw answer, or null when the input stream has closed. */
    const input = await io.readLine();
    finishAnswer(io);
    if (input === null) throw new EndOfInputError();
    /** Answer with surrounding whitespace removed. */
    const trimmed = input.trim();
    /** Trimmed answer, or the default when the user pressed enter. */
    const candidate = trimmed.length === 0 ? options.defaultValue : trimmed;
    if (candidate.length === 0) {
      io.write(`${warn(options.emptyMessage)}\n`);
      continue;
    }
    /** Validation failure to print, or null when `candidate` is acceptable. */
    const error = options.validate(candidate);
    if (error !== null) {
      io.write(`${bad(error)}\n`);
      continue;
    }
    return candidate;
  }
}

/**
 * Status of a command that stopped because the reader of stdout has gone.
 * A shell reports the same 141, 128 plus signal 13, for a process that SIGPIPE stopped.
 */
const BROKEN_PIPE_STATUS = 141;

/**
 * Read answers from the process terminal. `close` must be called so stdin does not keep the process alive.
 * Nothing reads stdin before the first `readLine`, and stdin is paused while no `readLine` waits,
 * so a child that shares the terminal gets the keystrokes typed while it runs.
 * The reader stays in line mode. Raw mode would stop the terminal from sending SIGINT on Ctrl-C.
 * Lines are queued by a listener that stays attached for the whole session. Subscribing once per question
 * drops lines that readline has already buffered from a pipe.
 * EPIPE on stdout stops the command at its next `write`, or at once when it waits for an answer.
 * EPIPE on stderr is ignored. Other stdout and stderr errors stay uncaught exceptions.
 */
export function createStdioPrompt(): PromptIo & { close(): void } {
  /** Line reader over stdin, opened by the first `readLine`. Its close event is end of input. */
  let reader: Interface | undefined;
  /** Lines already received, including a trailing null once the stream has closed. */
  const queued: Array<string | null> = [];
  /** `readLine` calls that arrived before the next line, oldest first. */
  const waiting: Array<{
    resolve: (line: string | null) => void;
    reject: (error: Error) => void;
  }> = [];
  /** True after the close event or `close`. Further closes do not enqueue another null. */
  let closed = false;
  /** True after a write to stdout failed with EPIPE. The next `write` stops the command. */
  let stdoutGone = false;

  /**
   * Deliver one line to the oldest waiter, or store it until somebody asks.
   * A null line means end of input. Stdin is paused once no `readLine` waits.
   */
  const push = (line: string | null) => {
    /** Waiter to wake, if a `readLine` call is already pending. */
    const waiter = waiting.shift();
    if (waiter) waiter.resolve(line);
    else queued.push(line);
    if (waiting.length === 0 && !closed) reader?.pause();
  };

  // SIGPIPE does not stop the process, so a closed reader arrives as an 'error' event after the write returns.
  // The listeners stay after `close`, because the event for the last write can come after it.
  process.stdout.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE') throw error;
    stdoutGone = true;
    // The question for a pending answer did not reach the user, so stop instead of waiting.
    for (const waiter of waiting.splice(0)) waiter.reject(new ExitError(BROKEN_PIPE_STATUS));
  });
  process.stderr.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE') throw error;
  });

  /** Start reading stdin and route its lines and close event to `push`. */
  const open = (): Interface => {
    /** Line reader. `terminal: false` keeps stdin out of raw mode. */
    const rl = createInterface({ input: process.stdin, terminal: false });
    rl.on('line', push);
    rl.on('close', () => {
      if (closed) return;
      closed = true;
      push(null);
    });
    return rl;
  };

  return {
    /**
     * Write prompt text to stdout.
     * Throws `ExitError` with status 141 when an earlier write to stdout failed with EPIPE.
     */
    write(text: string) {
      if (stdoutGone) throw new ExitError(BROKEN_PIPE_STATUS);
      process.stdout.write(text);
    },
    /**
     * Progress, warnings, and check results. Kept off stdout so pipes stay clean.
     * Does not throw when stderr has gone, because `runCli` reports its errors through this.
     */
    note(text: string) {
      process.stderr.write(text);
    },
    /**
     * Return the next queued line, reading stdin only while this call waits.
     * After close, further calls resolve to null instead of waiting forever.
     * A wait rejects with `ExitError` 141 when a write to stdout fails with EPIPE.
     */
    readLine() {
      /** Next buffered line, or null if the buffer's next item is end of input. */
      const next = queued.shift();
      if (next !== undefined) return Promise.resolve(next);
      if (closed) return Promise.resolve(null);
      reader ??= open();
      reader.resume();
      return new Promise((resolve, reject) => {
        waiting.push({ resolve, reject });
      });
    },
    /** Release stdin so the process can exit after the command finishes. */
    close() {
      closed = true;
      reader?.close();
    },
  };
}
