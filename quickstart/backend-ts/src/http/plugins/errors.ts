import { isJsCantonError } from '@canton-network/core-ledger-client';
import { t, ValidationError } from 'elysia';
import { LedgerApiError } from '../../integrations/ledger/error.ts';
import { TokenRegistryError } from '../../integrations/token-registry/error.ts';
import { TenantRegistrationError } from '../../modules/tenants/index.ts';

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

/**
 * Handles a stale PQS lookup and logs unexpected failures without publishing ledger diagnostics.
 * Logs messages only for Token Registry errors, which are free of upstream details.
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
  console.error(failureMessage, {
    errorName: error instanceof Error ? error.name : 'unknown error',
    ...(error instanceof TokenRegistryError && { message: error.message }),
    ...(error instanceof LedgerApiError && {
      commandId: error.commandId,
      updateId: error.updateId,
      ...(isJsCantonError(error.cause) && { code: error.cause.code }),
    }),
  });
  return actionProblem(500, 'Internal Server Error');
}

/** True when the ledger may still commit the command that failed with this cause. */
function isOutcomeUnknown(cause: unknown) {
  // Category 3 is Canton's "deadline exceeded, request state unknown".
  if (isJsCantonError(cause)) return cause.errorCategory === 3;
  // fetch reports a dropped connection as a TypeError.
  return (cause instanceof Error && cause.name === 'TimeoutError') || cause instanceof TypeError;
}

/**
 * Explains a failed submission that may have taken effect. Returns 409 for a command the ledger
 * already accepted or is still processing, 504 when the outcome is unknown, and undefined for any
 * other error. Only the in-progress 409 carries Retry-After, so clients can tell it from a final one.
 */
export function commandOutcomeProblem(error: unknown) {
  if (!(error instanceof LedgerApiError)) return undefined;
  const { cause, commandId } = error;
  if (isJsCantonError(cause) && cause.code === 'DUPLICATE_COMMAND')
    return actionProblem(409, 'This action was already submitted. Refresh to see the result.');
  if (isJsCantonError(cause) && cause.code === 'SUBMISSION_ALREADY_IN_FLIGHT') {
    const response = actionProblem(409, 'This action is still in progress. Refresh to check it.');
    response.headers.set('retry-after', '5');
    return response;
  }
  if (!isOutcomeUnknown(cause)) return undefined;
  console.error('Ledger command outcome is unknown', { commandId });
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
  console.error(logMessage, error instanceof Error ? error.name : 'unknown error');
  return problem(500, 'Internal Server Error');
}
