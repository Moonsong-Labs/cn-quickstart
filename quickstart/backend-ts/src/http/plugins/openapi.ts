import { openapi } from '@elysiajs/openapi';
import {
  acceptAppInstallRequestOperation,
  acceptAppInstallRequestPath,
  appInstallRequestsPath,
  appInstallsPath,
  cancelAppInstallOperation,
  cancelAppInstallPath,
  createLicenseOperation,
  createLicensePath,
  listAppInstallRequestsOperation,
  listAppInstallsOperation,
  rejectAppInstallRequestOperation,
  rejectAppInstallRequestPath,
} from '../routes/app-installations.ts';
import {
  withdrawRenewalOperation,
  withdrawRenewalPath,
} from '../routes/license-renewal-requests.ts';
import {
  completeRenewalOperation,
  completeRenewalPath,
  expireLicenseOperation,
  expireLicensePath,
  licensesPath,
  listLicensesOperation,
  renewLicenseOperation,
  renewLicensePath,
} from '../routes/licenses.ts';

/**
 * Serves the OpenAPI document and Scalar UI. Action routes are listed here by hand because they are
 * hidden from generation.
 */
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
        [appInstallRequestsPath]: { get: listAppInstallRequestsOperation },
        [appInstallsPath]: { get: listAppInstallsOperation },
        [acceptAppInstallRequestPath]: { post: acceptAppInstallRequestOperation },
        [rejectAppInstallRequestPath]: { post: rejectAppInstallRequestOperation },
        [cancelAppInstallPath]: { post: cancelAppInstallOperation },
        [createLicensePath]: { post: createLicenseOperation },
        [licensesPath]: { get: listLicensesOperation },
        [expireLicensePath]: { post: expireLicenseOperation },
        [renewLicensePath]: { post: renewLicenseOperation },
        [completeRenewalPath]: { post: completeRenewalOperation },
        [withdrawRenewalPath]: { post: withdrawRenewalOperation },
      },
    },
  });
}
