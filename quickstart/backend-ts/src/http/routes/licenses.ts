import { Elysia, status, t } from 'elysia';
import type { OpenAPIV3 } from 'openapi-types';
import type { Pool } from 'pg';
import { listLicenses } from '../../modules/licenses';

export const licensesPath = '/licenses';

const licenseIdentity = {
  contractId: t.String(),
  provider: t.String(),
  user: t.String(),
  uuid: t.String(),
  licenseNum: t.Integer(),
};
const dateTime = t.String({ format: 'date-time' });
const renewalResponse = t.Object({
  ...licenseIdentity,
  licenseFeeAmount: t.Number(),
  licenseFeeInstrument: t.String({ description: 'The id field of the fee instrument.' }),
  licenseExtensionDuration: t.String(),
  requestedAt: dateTime,
  settleBefore: dateTime,
  description: t.String(),
  requestId: t.String(),
  settleDeadlinePassed: t.Boolean(),
  allocationCid: t.Optional(t.String()),
});
const licenseListResponse = t.Array(
  t.Object({
    ...licenseIdentity,
    params: t.Object({ meta: t.Object({ data: t.Record(t.String(), t.String()) }) }),
    expiresAt: dateTime,
    isExpired: t.Boolean(),
    renewalRequests: t.Array(renewalResponse),
  }),
);
const problemMediaType = 'application/problem+json';
const errorResponse = t.Object({ message: t.String() });

function problemResponse(description: string) {
  return { description, content: { [problemMediaType]: { schema: errorResponse } } };
}

export const listLicensesOperation = {
  operationId: 'listLicenses',
  tags: ['Licenses'],
  responses: {
    200: {
      description: 'A list of licenses visible to the authenticated party',
      content: {
        'application/json': { schema: licenseListResponse as unknown as OpenAPIV3.SchemaObject },
      },
    },
    401: problemResponse('Not authenticated'),
    500: problemResponse('An internal server error occurred'),
  },
};

export function licenseRoutes(
  pqs: Pool,
  authenticatedParty: (
    request: Request,
    sessionId: unknown,
  ) => string | null | 403 | Promise<string | null | 403>,
) {
  return new Elysia({ name: 'licenses' }).get(
    licensesPath,
    async ({ request, cookie: { JSESSIONID }, set }) => {
      set.headers['cache-control'] = 'no-store';
      try {
        const party = await authenticatedParty(request, JSESSIONID.value);
        if (typeof party !== 'string') {
          set.headers['content-type'] = problemMediaType;
          return status(401, { message: 'Unauthorized' });
        }
        return await listLicenses(pqs, party);
      } catch (error) {
        console.error(
          'Listing licenses failed',
          error instanceof Error ? error.name : 'unknown error',
        );
        set.headers['content-type'] = problemMediaType;
        return status(500, { message: 'Internal Server Error' });
      }
    },
    {
      response: { 200: licenseListResponse, 401: errorResponse, 500: errorResponse },
      detail: listLicensesOperation,
    },
  );
}
