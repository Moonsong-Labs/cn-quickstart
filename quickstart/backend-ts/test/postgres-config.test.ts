import { expect, test } from 'vitest';
import { readPostgresConfig } from '../src/config/postgres.ts';

const validEnvironment = {
  POSTGRES_HOST: 'localhost',
  POSTGRES_DATABASE: 'pqs-app-provider',
  POSTGRES_USERNAME: 'cnadmin',
  POSTGRES_PASSWORD: 'secret',
};

test('reads required connection settings and PostgreSQL defaults', () => {
  expect(readPostgresConfig(validEnvironment)).toEqual({
    host: 'localhost',
    database: 'pqs-app-provider',
    user: 'cnadmin',
    password: 'secret',
    port: 5432,
    max: 10,
    connectionTimeoutMillis: 5000,
    statement_timeout: 30000,
  });
});

test('trims identifiers while preserving the configured password', () => {
  expect(
    readPostgresConfig({
      ...validEnvironment,
      POSTGRES_HOST: ' db.internal ',
      POSTGRES_DATABASE: ' pqs ',
      POSTGRES_USERNAME: ' cnadmin ',
      POSTGRES_PASSWORD: ' secret with spaces ',
      POSTGRES_PORT: '6543',
    }),
  ).toMatchObject({
    host: 'db.internal',
    database: 'pqs',
    user: 'cnadmin',
    password: ' secret with spaces ',
    port: 6543,
  });
});

test.each([
  'POSTGRES_HOST',
  'POSTGRES_DATABASE',
  'POSTGRES_USERNAME',
  'POSTGRES_PASSWORD',
] as const)('requires %s', (name) => {
  const env = { ...validEnvironment, [name]: undefined };
  expect(() => readPostgresConfig(env)).toThrow(`${name} is required for PQS database access`);
});

test.each(['0', '65536', '1.2', ' 5432 '])('rejects invalid POSTGRES_PORT value %j', (port) => {
  expect(() => readPostgresConfig({ ...validEnvironment, POSTGRES_PORT: port })).toThrow(
    'POSTGRES_PORT must be an integer between 1 and 65535',
  );
});
