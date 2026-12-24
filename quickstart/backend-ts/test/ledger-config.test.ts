import { expect, test } from 'vitest';
import { readLedgerConfig } from '../src/config/ledger.ts';

const environment = {
  LEDGER_API_URL: 'http://localhost:3975',
  LEDGER_API_ALLOW_HTTP: 'true',
  LEDGER_API_USER_ID: 'app-provider-backend',
};

test.each(['LEDGER_API_URL', 'LEDGER_API_USER_ID'])('Rejects missing or blank %s', (name) => {
  for (const value of [undefined, '', '   ']) {
    expect(() => readLedgerConfig({ ...environment, [name]: value })).toThrow(
      `${name} is required for Ledger API access`,
    );
  }
});

test('Refuses plain HTTP unless LEDGER_API_ALLOW_HTTP is true', () => {
  expect(() =>
    readLedgerConfig({
      ...environment,
      LEDGER_API_ALLOW_HTTP: undefined,
      LEDGER_OAUTH_ALLOW_HTTP: 'true',
    }),
  ).toThrow('LEDGER_API_URL must use HTTPS, or HTTP with LEDGER_API_ALLOW_HTTP=true');
});
