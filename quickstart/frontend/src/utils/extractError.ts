// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { type AxiosError, isAxiosError } from 'axios';
import type { ErrorResponse } from '../openapi.d.ts';

/** True for an error that axios threw, with or without a response. */
function isAxiosErrorWithErrorResponse(err: unknown): err is AxiosError<ErrorResponse> {
  return isAxiosError<ErrorResponse>(err);
}

/**
 * Reads the HTTP status and the message to show from a failed call. A response from the TypeScript
 * backend also has a trace ID, which is added to the message, because it finds the request in the logs.
 */
export function extractError(err: unknown): { status?: number; message?: string } {
  if (isAxiosErrorWithErrorResponse(err)) {
    const status = err.response?.status;
    const data = err.response?.data;
    const message = data?.message ?? `HTTP ${status ?? 'Unknown error'}`;
    const traceId: unknown = err.response?.headers['x-trace-id'];
    return {
      status,
      message: typeof traceId === 'string' ? `${message} (trace ID ${traceId})` : message,
    };
  }
  if (typeof err === 'object' && err !== null) {
    const record = err as { status?: unknown; message?: unknown };
    return {
      status: typeof record.status === 'number' ? record.status : undefined,
      message: typeof record.message === 'string' ? record.message : 'Unexpected error',
    };
  }
  return { message: 'Unexpected error' };
}
