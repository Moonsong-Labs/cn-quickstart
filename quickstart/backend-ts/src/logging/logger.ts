// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { currentTrace } from './trace.ts';

/**
 * Structured values written after the message, such as `commandId`. An undefined value is left out.
 * `message` and `level` are refused, because they would replace the line's own.
 * Never pass credentials, or error text from an upstream service that may contain them.
 */
export type LogFields = Readonly<
  Record<string, string | number | boolean | readonly string[] | undefined>
> & { readonly message?: never; readonly level?: never };

/** Writes one line with a message and its fields. */
type Log = (message: string, fields?: LogFields) => void;

/** Writes log lines under one component name. */
export interface Logger {
  info: Log;
  warn: Log;
  error: Log;
}

/**
 * Writes one JSON object per line to stdout, with the field names Canton and Splice use, so one lnav
 * format reads all three. A line logged while a request is handled carries that request's trace.
 */
function write(level: string, name: string, message: string, fields?: LogFields) {
  const trace = currentTrace();
  const line = {
    '@timestamp': new Date().toISOString(),
    level,
    logger_name: name,
    message,
    'trace-id': trace?.traceId,
    'span-id': trace?.spanId,
    'span-parent-id': trace?.parentSpanId,
    'span-name': trace?.spanName,
    ...fields,
  };
  process.stdout.write(`${JSON.stringify(line)}\n`);
}

/** Creates a logger for one component. The name starts with `backend.`, which tells its lines from Canton's. */
export function createLogger(component: string): Logger {
  const name = `backend.${component}`;
  return {
    info: (message, fields) => write('INFO', name, message, fields),
    warn: (message, fields) => write('WARN', name, message, fields),
    error: (message, fields) => write('ERROR', name, message, fields),
  };
}
