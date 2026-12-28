import { isJsCantonError } from '@canton-network/core-ledger-client';
import { t, ValidationError } from 'elysia';
import type { AuthorizationFailure } from '../../auth/route-authorization.ts';
import { LedgerApiError } from '../../integrations/ledger/error.ts';
import { PqsContractError } from '../../integrations/pqs/contracts.ts';
import { ScanError } from '../../integrations/scan/error.ts';
import { TokenRegistryError } from '../../integrations/token-registry/error.ts';
import { createLogger } from '../../logging/logger.ts';
import { TenantRegistrationError } from '../../modules/tenants/index.ts';

const log = createLogger('http');

export const problemMediaType = 'application/problem+json';
export const errorResponse = t.Object({ message: t.String() });

export function problemResponse(description: string) {
  return { description, content: { [problemMediaType]: { schema: errorResponse } } };
}

export function actionProblem(status: number, message: string) {
  const response = problem(status, message);
  response.headers.set('cache-control', 'no-store');
  return response;
}

/** Maps caller resolution failures to the action response format. */
export function actionAuthorizationProblem(failure: AuthorizationFailure) {
  return failure.kind === 'unauthenticated'
    ? actionProblem(401, 'Unauthorized')
    : actionProblem(403, 'Forbidden');
}

/**
 * Log fields for a failed PQS read: the operation, and the driver's error code when it has one, such as
 * an SQLSTATE or `ECONNREFUSED`. Leaves out the driver's text, which can hold query values. Empty for
 * any other error.
 */
export function pqsErrorFields(error: unknown) {
  if (!(error instanceof PqsContractError)) return {};
  const { cause, operation } = error;
  return {
    pqsOperation: operation,
    ...(cause instanceof Error &&
      'code' in cause &&
      typeof cause.code === 'string' && { errorCode: cause.code }),
  };
}

/**
 * Handles a stale PQS lookup and logs unexpected failures without publishing ledger diagnostics.
 * Logs an error message only when it is free of upstream details.
 */
export function actionError(
  { error, code }: { error: unknown; code: unknown },
  notFoundMessage: string,
  failureMessage: string,
) {
  if (error instanceof Response) return error;
  if (code === 'PARSE' || (error instanceof ValidationError && error.type !== 'response'))
    return actionProblem(400, 'Invalid request');
  if (
    error instanceof LedgerApiError &&
    isJsCantonError(error.cause) &&
    error.cause.code === 'CONTRACT_NOT_FOUND'
  )
    return actionProblem(404, notFoundMessage);
  log.error(failureMessage, {
    errorName: error instanceof Error ? error.name : 'unknown error',
    ...((error instanceof TokenRegistryError || error instanceof ScanError) && {
      errorMessage: error.message,
    }),
    ...pqsErrorFields(error),
    ...(error instanceof LedgerApiError && {
      commandId: error.commandId,
      updateId: error.updateId,
      ...(isJsCantonError(error.cause) && { errorCode: error.cause.code }),
    }),
  });
  return actionProblem(500, 'Internal Server Error');
}

/**
 * Explains a failed submission that may have taken effect. Returns 409 for a command the ledger
 * already accepted or is still processing, 504 when the outcome is unknown, and undefined for any
 * other error. Only the in-progress 409 carries Retry-After, so clients can tell it from a final one.
 */
export function commandOutcomeProblem(error: unknown) {
  if (!(error instanceof LedgerApiError) || !error.commandId) return undefined;
  const { cause, commandId, updateId } = error;
  if (!updateId && isJsCantonError(cause)) {
    if (cause.code === 'DUPLICATE_COMMAND')
      return actionProblem(409, 'This action was already submitted. Refresh to see the result.');
    if (cause.code === 'SUBMISSION_ALREADY_IN_FLIGHT') {
      const response = actionProblem(409, 'This action is still in progress. Refresh to check it.');
      response.headers.set('retry-after', '5');
      return response;
    }
    // Category 3 means the ledger timed out with the command state unknown.
    if (cause.errorCategory !== 3) return undefined;
  }
  log.error('Ledger command result unavailable', { commandId, updateId });
  return actionProblem(504, 'The action may still complete. Refresh before retrying.');
}

/** Preserves the API's JSON error shape and problem content type. */
export function problem(status: number, message: string) {
  return Response.json(
    { message },
    { status, headers: { 'content-type': 'application/problem+json' } },
  );
}

/** Maps errors to problem responses and logs unexpected failures as generic 500s. */
export function tenantRegistrationProblem(error: unknown, code: unknown, logMessage: string) {
  if (error instanceof Response) return error;
  if (error instanceof TenantRegistrationError) return problem(error.status, error.message);
  if (code === 'VALIDATION' || code === 'PARSE') return problem(400, 'Invalid request');
  log.error(logMessage, { errorName: error instanceof Error ? error.name : 'unknown error' });
  return problem(500, 'Internal Server Error');
}
