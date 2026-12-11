import { Elysia, t } from 'elysia';
import type { OpenAPIV3 } from 'openapi-types';
import type { Pool } from 'pg';
import type { LedgerConnection } from '../../integrations/ledger/connect.ts';
import { completeLicenseRenewal } from '../../modules/licenses/complete-renewal.ts';
import {
  expireLicense,
  listLicenses,
  type RenewalRegistry,
  requestLicenseRenewal,
} from '../../modules/licenses/index.ts';
import { parseRenewalRequest } from '../../modules/licenses/renewal-input.ts';
import {
  actionError,
  actionProblem,
  commandOutcomeProblem,
  errorResponse,
  problemResponse,
} from '../plugins/errors.ts';
import { choiceMetadata, commandIdQuery, hasMetadataShape, isJsonObject } from '../schemas.ts';
import { licenseRenewalRequestRoutes } from './license-renewal-requests.ts';

export const licensesPath = '/licenses';
const expireSuffix = ':expire';
export const expireLicensePath = `${licensesPath}/{contractId}${expireSuffix}`;
const renewSuffix = ':renew';
export const renewLicensePath = `${licensesPath}/{contractId}${renewSuffix}`;
const completeRenewalSuffix = ':complete-renewal';
export const completeRenewalPath = `${licensesPath}/{contractId}${completeRenewalSuffix}`;

/** Identifies the license actions that require administrative access. */
function isRenewalAction(action: string) {
  return action.endsWith(renewSuffix) || action.endsWith(completeRenewalSuffix);
}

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
/** Documents the renewal body. `parseRenewalRequest` validates it, to keep the fee's exact digits. */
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
/** Documents the completion body. The handler checks it, because these actions skip body parsing. */
const completeRenewalBody = t.Object({
  renewalRequestContractId: t.String({ pattern: '\\S' }),
  allocationContractId: t.String({ pattern: '\\S' }),
});
/** Maps each refused completion to its HTTP status. */
const completeRenewalStatus = { invalid: 400, forbidden: 403, missing: 404, expired: 409 } as const;
const licenseActionErrors = {
  400: problemResponse('Invalid request'),
  401: problemResponse('Not authenticated'),
  403: problemResponse('Forbidden'),
  404: problemResponse('License not found'),
  500: problemResponse('An internal server error occurred'),
};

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
    ...licenseActionErrors,
  },
};

/** OpenAPI entry for requesting a renewal. A 201 has no body and leaves the license active. */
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
    ...licenseActionErrors,
    409: problemResponse('Command already submitted'),
    504: problemResponse('Command outcome unknown'),
  },
};

/** OpenAPI entry for completing a renewal. A 200 returns the replacement license ID. */
export const completeRenewalOperation = {
  operationId: 'completeLicenseRenewal',
  tags: ['Licenses'],
  parameters: expireLicenseOperation.parameters,
  requestBody: {
    required: true,
    content: { 'application/json': { schema: completeRenewalBody } },
  },
  responses: {
    200: {
      description: 'License renewed successfully',
      content: { 'application/json': { schema: t.Object({ licenseId: t.String() }) } },
    },
    ...licenseActionErrors,
    404: problemResponse('License, renewal request or allocation not found'),
    409: problemResponse('Renewal settlement deadline has passed, or command already submitted'),
    504: problemResponse('Command outcome unknown'),
  },
};

/**
 * Mounts the license endpoints and renewal withdrawal. Parties list and expire their own licenses, while
 * renewal actions require the App Provider admin. Without a registry, requesting or completing a
 * renewal fails with a 500.
 */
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
    .use(licenseRenewalRequestRoutes(pqs, ledger, providerParty, authorizeAppProvider))
    .get(
      licensesPath,
      async ({ request, cookie: { JSESSIONID }, set }) => {
        set.headers['cache-control'] = 'no-store';
        try {
          const party = await authenticatedParty(request, JSESSIONID.value);
          if (typeof party !== 'string') return actionProblem(401, 'Unauthorized');
          return Response.json(await listLicenses(pqs, party));
        } catch (error) {
          console.error(
            'Listing licenses failed',
            error instanceof Error ? error.name : 'unknown error',
          );
          return actionProblem(500, 'Internal Server Error');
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

        if (params.contractAction.endsWith(completeRenewalSuffix)) {
          const licenseId = params.contractAction.slice(0, -completeRenewalSuffix.length);
          if (!licenseId.trim()) throw actionProblem(400, 'Invalid contract ID');
          const input: unknown = await request.json().catch(() => {
            throw actionProblem(400, 'Invalid request');
          });
          if (
            !isJsonObject(input) ||
            typeof input.renewalRequestContractId !== 'string' ||
            !input.renewalRequestContractId.trim() ||
            typeof input.allocationContractId !== 'string' ||
            !input.allocationContractId.trim()
          )
            throw actionProblem(400, 'Invalid renewal or allocation contract ID');

          const result = await completeLicenseRenewal(pqs, ledger, registry, providerParty, {
            licenseId,
            renewalRequestContractId: input.renewalRequestContractId,
            allocationContractId: input.allocationContractId,
            commandId: query.commandId,
          });
          if (result.kind !== 'completed')
            throw actionProblem(completeRenewalStatus[result.kind], result.message);
          return { licenseId: result.licenseId };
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
        // Authorize renewal actions before parsing. The fee parser also needs the raw JSON.
        parse({ params }) {
          if (isRenewalAction(params.contractAction)) return null;
        },
        async transform({ request, cookie, params, set, body }) {
          set.headers['cache-control'] = 'no-store';
          if (isRenewalAction(params.contractAction)) {
            const access = await authorizeAppProvider(
              request,
              cookie.JSESSIONID.value,
              cookie['XSRF-TOKEN'].value,
            );
            if (access !== 200)
              throw actionProblem(access, access === 401 ? 'Unauthorized' : 'Forbidden');
            const mediaType = request.headers.get('content-type')?.split(';', 1)[0].trim() ?? '';
            if (!/^application\/(?:json|[^/;+]+\+json)$/i.test(mediaType))
              throw actionProblem(400, 'Invalid request');
            return;
          }
          if (!params.contractAction.endsWith(expireSuffix)) throw actionProblem(404, 'Not found');
          if (!hasMetadataShape(body?.meta)) throw actionProblem(400, 'Invalid metadata');
        },
        error: (context) =>
          (isRenewalAction(context.params.contractAction)
            ? commandOutcomeProblem(context.error)
            : undefined) ??
          actionError(
            context,
            context.params.contractAction.endsWith(completeRenewalSuffix)
              ? 'License, renewal request or allocation not found'
              : 'License not found',
            isRenewalAction(context.params.contractAction)
              ? 'Processing license renewal failed'
              : 'Expiring license failed',
          ),
      },
    );
}
