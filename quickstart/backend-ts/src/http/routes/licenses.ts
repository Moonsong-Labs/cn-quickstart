import { Elysia, status, t } from 'elysia';
import type { OpenAPIV3 } from 'openapi-types';
import type { Pool } from 'pg';
import type { LedgerConnection } from '../../integrations/ledger/connect';
import {
  expireLicense,
  listLicenses,
  type RenewalRegistry,
  requestLicenseRenewal,
} from '../../modules/licenses';
import { parseRenewalRequest } from '../../modules/licenses/renewal-input';
import {
  actionError,
  actionProblem,
  errorResponse,
  problemMediaType,
  problemResponse,
} from '../plugins/errors';
import { choiceMetadata, commandIdQuery, hasMetadataShape } from '../schemas';

export const licensesPath = '/licenses';
const expireSuffix = ':expire';
export const expireLicensePath = `${licensesPath}/{contractId}${expireSuffix}`;
const renewSuffix = ':renew';
export const renewLicensePath = `${licensesPath}/{contractId}${renewSuffix}`;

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
const renewBody = t.Object({
  licenseFeeCc: t.Number({ exclusiveMinimum: 0 }),
  licenseExtensionDuration: t.String({
    description: 'Positive ISO-8601 duration of at least one microsecond',
  }),
  settleBeforeDuration: t.String({
    description: 'ISO-8601 duration until the settlement deadline',
  }),
  description: t.String(),
});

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

export const renewLicenseOperation = {
  operationId: 'renewLicense',
  tags: ['Licenses'],
  parameters: expireLicenseOperation.parameters,
  requestBody: {
    required: true,
    content: { 'application/json': { schema: renewBody as unknown as OpenAPIV3.SchemaObject } },
  },
  responses: {
    201: { description: 'Renewal offer/payment request created' },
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
  authorizeAppProvider: (
    request: Request,
    sessionId: unknown,
    csrfCookie: unknown,
  ) => 200 | 401 | 403 | Promise<200 | 401 | 403>,
  registry?: RenewalRegistry,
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
        if (params.contractAction.endsWith(renewSuffix)) {
          const contractId = params.contractAction.slice(0, -renewSuffix.length);
          if (!contractId.trim()) throw actionProblem(400, 'Invalid contract ID');
          const mediaType = request.headers.get('content-type')?.split(';', 1)[0].trim() ?? '';
          if (!/^application\/(?:json|[^/;+]+\+json)$/i.test(mediaType))
            throw actionProblem(400, 'Invalid request');
          const input = parseRenewalRequest(await request.text());
          if (!input.ok) throw actionProblem(400, input.message);
          const result = await requestLicenseRenewal(
            pqs,
            ledger,
            registry,
            providerParty,
            contractId,
            query.commandId,
            input,
          );
          if (result === 'missing') throw actionProblem(404, 'License not found');
          if (result === 'forbidden') throw actionProblem(403, 'Forbidden');
          if (result === 'invalid-deadline')
            throw actionProblem(400, 'Invalid settleBeforeDuration');
          return new Response(null, { status: 201 });
        }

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
          meta: { values: body?.meta.data ?? {} },
        });
        if (result === 'missing') throw actionProblem(404, 'License not found');
        if (result === 'forbidden') throw actionProblem(403, 'Forbidden');
        set.headers['content-type'] = 'text/plain; charset=utf-8';
        return 'License expired successfully';
      },
      {
        detail: { hide: true },
        query: commandIdQuery,
        body: t.Union([expireBody, t.Null()]),
        // Leave the raw renewal body for lossless number parsing after the admin check.
        parse({ params }) {
          if (params.contractAction.endsWith(renewSuffix)) return null;
        },
        async transform({ request, cookie, params, set, body }) {
          set.headers['cache-control'] = 'no-store';
          if (params.contractAction.endsWith(renewSuffix)) {
            const access = await authorizeAppProvider(
              request,
              cookie.JSESSIONID.value,
              cookie['XSRF-TOKEN'].value,
            );
            if (access !== 200)
              throw actionProblem(access, access === 401 ? 'Unauthorized' : 'Forbidden');
            return;
          }
          if (!params.contractAction.endsWith(expireSuffix)) throw actionProblem(404, 'Not found');
          if (!hasMetadataShape(body?.meta)) throw actionProblem(400, 'Invalid metadata');
        },
        error: (context) =>
          actionError(
            context,
            'License not found',
            context.params.contractAction.endsWith(renewSuffix)
              ? 'Requesting license renewal failed'
              : 'Expiring license failed',
          ),
      },
    );
}
