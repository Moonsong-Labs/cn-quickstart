import { Pool } from 'pg';
import { afterEach, expect, test, vi } from 'vitest';
import { AppInstall, License, LicenseRenewalRequest } from '../src/daml/licensing.ts';
import { findActiveById, listActive, listActiveByKey } from '../src/integrations/pqs/contracts.ts';

const pools: Pool[] = [];

function poolWithRows(rows: object[] = []) {
  const pool = new Pool({
    host: '127.0.0.1',
    database: 'pqs-test',
    user: 'pqs-test',
    password: 'test',
  });
  pools.push(pool);
  const query = vi.spyOn(pool, 'query').mockResolvedValue({ rows } as never);
  return { pool, query };
}

afterEach(async () => {
  await Promise.all(pools.splice(0).map((pool) => pool.end()));
});

const licenseKey = {
  provider: 'provider::test',
  user: 'user::test',
  uuid: '00000000-0000-4000-8000-000000000001',
};

test('lists active contracts by the encoded template key and decodes all matches', async () => {
  const { pool, query } = poolWithRows([
    {
      contract_id: 'license-1',
      payload: {
        provider: licenseKey.provider,
        user: licenseKey.user,
        uuid: licenseKey.uuid,
        licenseNum: '9007199254740993',
        expiresAt: '2026-10-30T00:00:00Z',
        params: { meta: { values: {} } },
      },
    },
    {
      contract_id: 'license-2',
      payload: {
        provider: licenseKey.provider,
        user: licenseKey.user,
        uuid: licenseKey.uuid,
        licenseNum: '9007199254740993',
        expiresAt: '2026-10-31T00:00:00Z',
        params: { meta: { values: {} } },
      },
    },
  ]);

  const contracts = await listActiveByKey(pool, License, licenseKey);

  expect(query).toHaveBeenCalledWith(
    'SELECT contract_id, payload FROM active($1) WHERE contract_key = $2::jsonb',
    ['quickstart-licensing:Licensing.License:License', JSON.stringify(licenseKey)],
  );
  expect(contracts.map(({ contractId }) => contractId.toString())).toEqual([
    'license-1',
    'license-2',
  ]);
  expect(contracts[0]?.payload.licenseNum).toBe('9007199254740993');
});

test('rejects invalid and unkeyed contract keys before querying PQS', async () => {
  const { pool, query } = poolWithRows();

  // @ts-expect-error License keys require provider, user, and uuid.
  await expect(listActiveByKey(pool, License, { provider: 'provider::test' })).rejects.toThrow(
    'Failed to encode PQS contract key',
  );
  // @ts-expect-error provider must be a Daml Party string.
  await expect(listActiveByKey(pool, License, { ...licenseKey, provider: 42 })).rejects.toThrow(
    'Failed to encode PQS contract key',
  );
  await expect(listActiveByKey(pool, AppInstall, undefined)).rejects.toThrow(
    'Failed to encode PQS contract key',
  );
  expect(query).not.toHaveBeenCalled();
});

test('wraps key query failures with template context and preserves the cause', async () => {
  const { pool, query } = poolWithRows();
  const databaseError = new Error('connection rejected');
  query.mockRejectedValue(databaseError as never);

  await expect(listActiveByKey(pool, License, licenseKey)).rejects.toMatchObject({
    message:
      'Failed to list active PQS contracts by key for #quickstart-licensing:Licensing.License:License',
    cause: databaseError,
  });
});

test('wraps malformed key-query payloads with contract context', async () => {
  const { pool } = poolWithRows([{ contract_id: 'bad-license', payload: { provider: 42 } }]);

  await expect(listActiveByKey(pool, License, licenseKey)).rejects.toThrow(
    'Failed to decode PQS contract bad-license for #quickstart-licensing:Licensing.License:License',
  );
});

test('decodes renewal amounts, time values, and large integers without conversion', async () => {
  const payload = {
    requestId: 'renewal-1',
    provider: 'provider::test',
    user: 'user::test',
    uuid: licenseKey.uuid,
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
  const { pool } = poolWithRows([{ contract_id: 'renewal-1', payload }]);

  const contract = await findActiveById(pool, LicenseRenewalRequest, 'renewal-1');

  if (!contract) throw new Error('Expected an active renewal request');
  expect(LicenseRenewalRequest.encode(contract.payload)).toEqual(payload);
});

test('rejects a lookup that returns multiple active contracts', async () => {
  const { pool } = poolWithRows([
    { contract_id: 'first', payload: {} },
    { contract_id: 'second', payload: {} },
  ]);

  await expect(findActiveById(pool, AppInstall, 'duplicate')).rejects.toThrow(
    'Multiple active PQS contracts returned for #quickstart-licensing:Licensing.AppInstall:AppInstall',
  );
});

test('wraps contract decoding errors with template and contract context', async () => {
  const { pool } = poolWithRows([{ contract_id: 'bad-payload', payload: { user: 42 } }]);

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
  const { pool, query } = poolWithRows();
  const databaseError = new Error('connection rejected');
  query.mockRejectedValue(databaseError as never);

  await expect(listActive(pool, AppInstall)).rejects.toMatchObject({
    message:
      'Failed to list active PQS contracts for #quickstart-licensing:Licensing.AppInstall:AppInstall',
    cause: databaseError,
  });
});

test('wraps lookup query failures with template context and preserves the cause', async () => {
  const { pool, query } = poolWithRows();
  const databaseError = new Error('connection rejected');
  query.mockRejectedValue(databaseError as never);

  await expect(findActiveById(pool, AppInstall, 'install-1')).rejects.toMatchObject({
    message:
      'Failed to find active PQS contract for #quickstart-licensing:Licensing.AppInstall:AppInstall',
    cause: databaseError,
  });
});
