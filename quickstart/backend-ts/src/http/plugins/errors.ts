import { TenantRegistrationError } from '../../modules/tenants/index.ts';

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
