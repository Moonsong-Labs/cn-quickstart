import { expect, test } from 'vitest';
import { AppInstall, LicenseRenewalRequest } from '../src/daml/licensing.ts';
import { findActiveById, listActive } from '../src/integrations/pqs/contracts.ts';
import { stubPool } from './fixtures/app.ts';

test('decodes renewal amounts, time values, and large integers without conversion', async () => {
  const payload = {
    requestId: 'renewal-1',
    provider: 'provider::test',
    user: 'user::test',
    uuid: '00000000-0000-4000-8000-000000000001',
    licenseNum: '9007199254740993',
    licenseFeeAmount: '123456789012345678.1234567890',
    licenseFeeInstrumentId: { admin: 'issuer::test', id: 'test-token' },
    licenseExtensionDuration: { microseconds: '86400000000' },
    settlementReference: 'settlement-reference',
    originalRequestCid: null,
    settleBefore: '2026-10-22T14:00:00.123456Z',
    requestedAt: '2026-10-22T12:00:00.123456Z',
    description: 'Renew test license',
  };
  const { pool } = stubPool([{ contract_id: 'renewal-1', payload }]);

  const contract = await findActiveById(pool, LicenseRenewalRequest, 'renewal-1');

  if (!contract) throw new Error('Expected an active renewal request');
  expect(LicenseRenewalRequest.encode(contract.payload)).toEqual(payload);
});

test('rejects a lookup that returns multiple active contracts', async () => {
  const { pool } = stubPool([
    { contract_id: 'first', payload: {} },
    { contract_id: 'second', payload: {} },
  ]);

  await expect(findActiveById(pool, AppInstall, 'duplicate')).rejects.toThrow(
    'Multiple active PQS contracts returned for #quickstart-licensing:Licensing.AppInstall:AppInstall',
  );
});

test('wraps contract decoding errors with template and contract context', async () => {
  const { pool } = stubPool([{ contract_id: 'bad-payload', payload: { user: 42 } }]);

  const error = await listActive(pool, AppInstall).then(
    () => {
      throw new Error('Expected contract decoding to fail');
    },
    (cause: unknown) => cause as Error,
  );

  expect(error.message).toBe(
    'Failed to decode PQS contract bad-payload for #quickstart-licensing:Licensing.AppInstall:AppInstall',
  );
  expect(error.cause).toMatchObject({
    kind: 'DecoderError',
    message: expect.stringContaining("the key 'provider' is required"),
  });
});

test('wraps query failures with template context and preserves the cause', async () => {
  const { pool, query } = stubPool();
  const databaseError = new Error('connection rejected');
  query.mockRejectedValue(databaseError as never);

  await expect(listActive(pool, AppInstall)).rejects.toMatchObject({
    message:
      'Failed to list active PQS contracts for #quickstart-licensing:Licensing.AppInstall:AppInstall',
    cause: databaseError,
  });
});

test('wraps lookup query failures with template context and preserves the cause', async () => {
  const { pool, query } = stubPool();
  const databaseError = new Error('connection rejected');
  query.mockRejectedValue(databaseError as never);

  await expect(findActiveById(pool, AppInstall, 'install-1')).rejects.toMatchObject({
    message:
      'Failed to find active PQS contract for #quickstart-licensing:Licensing.AppInstall:AppInstall',
    cause: databaseError,
  });
});
