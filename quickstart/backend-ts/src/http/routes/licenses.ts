import { Elysia, status, t } from 'elysia';
import type { OpenAPIV3 } from 'openapi-types';
import type { Pool } from 'pg';
import type { ResolveCaller } from '../../auth/route-authorization';
import type { LedgerConnection } from '../../integrations/ledger/connect';
import {
  expireLicense,
  listLicenses,
  type RenewalRegistry,
  requestLicenseRenewal,
} from '../../modules/licenses';
import { completeLicenseRenewal } from '../../modules/licenses/complete-renewal';
import { parseRenewalRequest } from '../../modules/licenses/renewal-input';
import {
  actionAuthorizationProblem,
  actionError,
  actionProblem,
  errorResponse,
  problemMediaType,
  problemResponse,
} from '../plugins/errors';
import { choiceMetadata, commandIdQuery, hasMetadataShape, isJsonObject } from '../schemas';
import { contractActions } from './contract-actions';
import { licenseRenewalRequestRoutes, renewalRequests } from './license-renewal-requests';

const licensesPath = '/licenses';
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
const completeRenewalBody = t.Object({
  renewalRequestContractId: t.String({ pattern: '\\S' }),
  allocationContractId: t.String({ pattern: '\\S' }),
});
const completeRenewalStatus = { invalid: 400, forbidden: 403, missing: 404, expired: 409 } as const;
const licenseActionErrors = {
  400: problemResponse('Invalid request'),
  401: problemResponse('Not authenticated'),
  403: problemResponse('Forbidden'),
  404: problemResponse('License not found'),
  500: problemResponse('An internal server error occurred'),
};

const listLicensesOperation = {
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

const expireLicenseOperation = {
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

const renewLicenseOperation = {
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
  },
};

const completeRenewalOperation = {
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
    409: problemResponse('Renewal settlement deadline has passed'),
  },
};

const licenseActions = contractActions(licensesPath, {
  expire: expireLicenseOperation,
  renew: renewLicenseOperation,
  'complete-renewal': completeRenewalOperation,
});

export const licenses = {
  [licensesPath]: { get: listLicensesOperation },
  ...licenseActions.paths,
  ...renewalRequests,
};

function isRenewalAction(action: string | undefined) {
  return action === 'renew' || action === 'complete-renewal';
}

export function licenseRoutes(
  pqs: Pool,
  ledger: LedgerConnection,
  providerParty: string,
  resolveCaller: ResolveCaller,
  registry?: RenewalRegistry,
) {
  return new Elysia({ name: 'licenses' })
    .use(licenseRenewalRequestRoutes(pqs, ledger, providerParty, resolveCaller))
    .get(
      licensesPath,
      async ({ request, cookie: { JSESSIONID }, set }) => {
        set.headers['cache-control'] = 'no-store';
        try {
          const caller = await resolveCaller(request, JSESSIONID.value);
          if (caller.kind !== 'party') {
            set.headers['content-type'] = problemMediaType;
            return status(401, { message: 'Unauthorized' });
          }
          return await listLicenses(pqs, caller.party);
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
      licenseActions.route,
      async ({ request, cookie, params, query, body, set }) => {
        const { action, contractId } = licenseActions.requireAction(params.contractAction);
        switch (action) {
          case 'renew': {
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

          case 'complete-renewal': {
            if (!contractId.trim()) throw actionProblem(400, 'Invalid contract ID');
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
              licenseId: contractId,
              renewalRequestContractId: input.renewalRequestContractId,
              allocationContractId: input.allocationContractId,
              commandId: query.commandId,
            });
            if (result.kind !== 'completed')
              throw actionProblem(completeRenewalStatus[result.kind], result.message);
            return { licenseId: result.licenseId };
          }

          case 'expire': {
            const caller = await resolveCaller(
              request,
              cookie.JSESSIONID.value,
              cookie['XSRF-TOKEN'].value,
            );
            if (caller.kind !== 'party') throw actionAuthorizationProblem(caller);

            if (!contractId.trim()) throw actionProblem(400, 'Invalid contract ID');
            const result = await expireLicense(pqs, ledger, providerParty, {
              contractId,
              commandId: query.commandId,
              party: caller.party,
              meta: { values: body?.meta.data ?? {} },
            });
            if (result === 'missing') throw actionProblem(404, 'License not found');
            if (result === 'forbidden') throw actionProblem(403, 'Forbidden');
            set.headers['content-type'] = 'text/plain; charset=utf-8';
            return 'License expired successfully';
          }
          default:
            throw new Error(`Unhandled contract action: ${action satisfies never}`);
        }
      },
      {
        detail: { hide: true },
        query: commandIdQuery,
        body: t.Union([expireBody, t.Null()]),
        // Authorize renewal actions before parsing. The fee parser also needs the raw JSON.
        parse({ params }) {
          if (isRenewalAction(licenseActions.match(params.contractAction)?.action)) return null;
        },
        async transform({ request, cookie, params, set, body }) {
          set.headers['cache-control'] = 'no-store';
          const { action } = licenseActions.requireAction(params.contractAction);
          if (isRenewalAction(action)) {
            const caller = await resolveCaller(
              request,
              cookie.JSESSIONID.value,
              cookie['XSRF-TOKEN'].value,
            );
            if (caller.kind !== 'party') throw actionAuthorizationProblem(caller);
            if (!caller.isAdmin) throw actionProblem(403, 'Forbidden');
            const mediaType = request.headers.get('content-type')?.split(';', 1)[0].trim() ?? '';
            if (!/^application\/(?:json|[^/;+]+\+json)$/i.test(mediaType))
              throw actionProblem(400, 'Invalid request');
            return;
          }
          if (!hasMetadataShape(body?.meta)) throw actionProblem(400, 'Invalid metadata');
        },
        error: (context) => {
          const action = licenseActions.match(context.params.contractAction)?.action;
          return actionError(
            context,
            action === 'complete-renewal'
              ? 'License, renewal request or allocation not found'
              : 'License not found',
            isRenewalAction(action)
              ? 'Processing license renewal failed'
              : 'Expiring license failed',
          );
        },
      },
    );
}
