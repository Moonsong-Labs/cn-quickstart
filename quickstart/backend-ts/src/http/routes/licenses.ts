import { Elysia, status, t } from 'elysia';
import type { OpenAPIV3 } from 'openapi-types';
import type { Pool } from 'pg';
import type { LedgerConnection } from '../../integrations/ledger/connect.ts';
import { expireLicense, listLicenses } from '../../modules/licenses/index.ts';
import {
  actionError,
  actionProblem,
  errorResponse,
  problemMediaType,
  problemResponse,
} from '../plugins/errors.ts';
import { choiceMetadata, commandIdQuery, hasMetadataShape } from '../schemas.ts';

export const licensesPath = '/licenses';
const expireSuffix = ':expire';
export const expireLicensePath = `${licensesPath}/{contractId}${expireSuffix}`;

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
const expireBody = t.Object({ meta: choiceMetadata });
const expireResponse = t.String();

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

export const expireLicenseOperation = {
  operationId: 'expireLicense',
  tags: ['Licenses'],
  parameters: [
    { name: 'contractId', in: 'path', required: true, schema: { type: 'string' as const } },
    { name: 'commandId', in: 'query', required: true, schema: commandIdQuery.properties.commandId },
  ],
  requestBody: {
    required: true,
    content: { 'application/json': { schema: expireBody } },
  },
  responses: {
    200: { description: 'License expired', content: { 'text/plain': { schema: expireResponse } } },
    400: problemResponse('Invalid request'),
    401: problemResponse('Not authenticated'),
    403: problemResponse('Forbidden'),
    404: problemResponse('License not found'),
    500: problemResponse('An internal server error occurred'),
  },
};

export function licenseRoutes(
  pqs: Pool,
  ledger: LedgerConnection,
  providerParty: string,
  authenticatedParty: (
    request: Request,
    sessionId: unknown,
    csrfCookie?: unknown,
  ) => string | null | 403 | Promise<string | null | 403>,
) {
  return new Elysia({ name: 'licenses' })
    .get(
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
    )
    .post(
      `${licensesPath}/:contractAction`,
      async ({ request, cookie, params, query, body, set }) => {
        const party = await authenticatedParty(
          request,
          cookie.JSESSIONID.value,
          cookie['XSRF-TOKEN'].value,
        );
        if (party === null) throw actionProblem(401, 'Unauthorized');
        if (party === 403) throw actionProblem(403, 'Forbidden');

        const contractId = params.contractAction.slice(0, -expireSuffix.length);
        if (!contractId.trim()) throw actionProblem(400, 'Invalid contract ID');
        const result = await expireLicense(pqs, ledger, providerParty, {
          contractId,
          commandId: query.commandId,
          party,
          meta: { values: body.meta.data ?? {} },
        });
        if (result === 'missing') throw actionProblem(404, 'License not found');
        if (result === 'forbidden') throw actionProblem(403, 'Forbidden');
        set.headers['content-type'] = 'text/plain; charset=utf-8';
        return 'License expired successfully';
      },
      {
        detail: { hide: true },
        query: commandIdQuery,
        body: expireBody,
        response: { 200: expireResponse },
        transform({ params, set, body }) {
          set.headers['cache-control'] = 'no-store';
          if (!params.contractAction.endsWith(expireSuffix)) throw actionProblem(404, 'Not found');
          if (!hasMetadataShape(body?.meta)) throw actionProblem(400, 'Invalid metadata');
        },
        error: (context) => actionError(context, 'License not found', 'Expiring license failed'),
      },
    );
}
