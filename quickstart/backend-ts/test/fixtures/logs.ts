// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { onTestFinished, vi } from 'vitest';

/** One parsed log line. */
export type LogLine = Record<string, unknown>;

/**
 * Collects the backend's log lines instead of printing them, until the test ends.
 * The returned function gives the lines so far, or only those at `level`. It throws when the backend
 * wrote something that is not JSON.
 */
export function captureLogs() {
  const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  onTestFinished(() => write.mockRestore());
  return (level?: 'INFO' | 'WARN' | 'ERROR'): LogLine[] =>
    write.mock.calls
      .map(([line]) => JSON.parse(String(line)) as LogLine)
      .filter((line) => level === undefined || line.level === level);
}
