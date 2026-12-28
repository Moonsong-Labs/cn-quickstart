import { expect, test } from 'vitest';
import { oidcTenantRoutes } from '../src/http/routes/oidc-tenants.ts';
import { tenantRegistrationRoutes } from '../src/http/routes/tenant-registration.ts';
import { captureLogs } from './fixtures/logs.ts';

/** Exercises both real route hooks with an unexpected authorization failure. */
test.each(['oidc', 'shared-secret'])(
  '%s tenant failures return a generic logged 500',
  async (mode) => {
    /** Simulates an internal failure whose details must not reach the client. */
    function fail(): never {
      throw new Error('private connection details');
    }
    /** Selects the real administrative routes with a failing authorization dependency. */
    const app =
      mode === 'oidc'
        ? oidcTenantRoutes(new Map(), false, fail, fail, () => {})
        : tenantRegistrationRoutes([], fail, () => {});
    const logs = captureLogs();
    /** Calls the public endpoint so Elysia's error hook determines the response. */
    const response = await app.handle(new Request('http://localhost/admin/tenant-registrations'));
    expect(response.status).toBe(500);
    expect(response.headers.get('content-type')).toContain('application/problem+json');
    expect(await response.json()).toEqual({ message: 'Internal Server Error' });
    expect(logs()).toEqual([
      expect.objectContaining({
        level: 'ERROR',
        message:
          mode === 'oidc'
            ? 'OIDC tenant administration failed'
            : 'Shared-secret tenant administration failed',
        errorName: 'Error',
      }),
    ]);
    expect(JSON.stringify(logs())).not.toContain('private');
  },
);
