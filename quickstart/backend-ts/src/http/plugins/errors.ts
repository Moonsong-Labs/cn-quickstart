import { isJsCantonError } from '@canton-network/core-ledger-client';
import { type Context, status, t, ValidationError } from 'elysia';
import type { AuthorizationFailure } from '../../auth/route-authorization';
import { LedgerApiError } from '../../integrations/ledger/error';
import { TenantRegistrationError } from '../../modules/tenants';

const problemMediaType = 'application/problem+json';
export const errorResponse = t.Object({ message: t.String() });

export function problemResponse(description: string) {
  return { description, content: { [problemMediaType]: { schema: errorResponse } } };
}

export function actionProblem(status: number, message: string) {
  const response = problem(status, message);
  response.headers.set('cache-control', 'no-store');
  return response;
}

export function actionAuthorizationProblem(failure: AuthorizationFailure) {
  return failure.kind === 'unauthenticated'
    ? actionProblem(401, 'Unauthorized')
    : actionProblem(403, 'Forbidden');
}

/** Logs selected diagnostics and sends the generic failure in the route's response format. */
export function internalServerError<T>(
  error: unknown,
  failureMessage: string,
  respond: (code: 500, message: string) => T,
  details?: Record<string, string | number | undefined>,
) {
  console.error(failureMessage, {
    errorName: error instanceof Error ? error.name : 'unknown error',
    ...details,
  });
  return respond(500, 'Internal Server Error');
}

/** Handles a stale PQS lookup and logs unexpected failures without publishing ledger diagnostics. */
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
  return internalServerError(
    error,
    failureMessage,
    actionProblem,
    error instanceof LedgerApiError
      ? {
          commandId: error.commandId,
          updateId: error.updateId,
          ...(isJsCantonError(error.cause) && { code: error.cause.code }),
        }
      : undefined,
  );
}

/** Keeps the declared response schemas active on routes that return typed statuses. */
export function problemStatus<Code extends number>(
  { headers }: Pick<Context['set'], 'headers'>,
  code: Code,
  message: string,
) {
  headers['content-type'] = problemMediaType;
  return status(code, { message });
}

export function problem(status: number, message: string) {
  return Response.json(
    { message },
    {
      status,
      headers: { 'content-type': problemMediaType },
    },
  );
}

/** Maps errors to problem responses and logs unexpected failures as generic 500s. */
export function tenantRegistrationProblem(error: unknown, code: unknown, logMessage: string) {
  if (error instanceof Response) return error;
  if (error instanceof TenantRegistrationError) return problem(error.status, error.message);
  if (code === 'VALIDATION' || code === 'PARSE') return problem(400, 'Invalid request');
  return internalServerError(error, logMessage, problem);
}
