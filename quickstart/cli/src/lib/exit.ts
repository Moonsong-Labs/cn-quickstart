// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

/**
 * Stops a command with a process status and no extra message.
 * `runCli` turns it into the status code. An empty message is not written,
 * because the command has already explained the failure on stderr.
 */
export class ExitError extends Error {
  /** Process status of the failed command, which can be the status of its child. */
  readonly status: number;

  constructor(status: number, message = '') {
    super(message);
    this.name = 'ExitError';
    this.status = status;
  }
}

/**
 * Continue when `status` is 0. Otherwise stop the command with that status.
 * Use this at the end of a Commander action so a failed step is not reported as success.
 */
export function exitUnless(status: number): void {
  if (status !== 0) throw new ExitError(status);
}
