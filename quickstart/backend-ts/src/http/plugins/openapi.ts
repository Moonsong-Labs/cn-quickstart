import { openapi } from '@elysiajs/openapi';
import {
  installationRequests,
  installations,
  listAppInstallRequestsOperation,
  listAppInstallsOperation,
} from '../routes/app-installations.ts';
import { renewals } from '../routes/license-renewal-requests.ts';
import { licenses, listLicensesOperation } from '../routes/licenses.ts';

/** Documents the public action paths in place of Elysia's internal dispatch routes. */
export function createApiDocumentation() {
  return openapi({
    scalar: { version: '1.75.1' },
    documentation: {
      openapi: '3.1.0',
      info: {
        title: 'CN Quickstart Backend API',
        version: '0.0.0',
        description: 'HTTP API for the CN Quickstart licensing application.',
      },
      tags: [{ name: 'System', description: 'Server health and operational endpoints.' }],
      paths: {
        [installationRequests.base]: { get: listAppInstallRequestsOperation },
        [installations.base]: { get: listAppInstallsOperation },
        ...installationRequests.paths,
        ...installations.paths,
        [licenses.base]: { get: listLicensesOperation },
        ...licenses.paths,
        ...renewals.paths,
      },
    },
  });
}
