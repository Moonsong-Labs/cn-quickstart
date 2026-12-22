import type { PoolConfig } from 'pg';

type Environment = Readonly<Record<string, string | undefined>>;

export function readPostgresConfig(env: Environment = process.env): PoolConfig {
  function required(name: string): string {
    const value = env[name]?.trim();
    if (!value) throw new Error(`${name} is required for PQS database access`);
    return value;
  }

  const host = required('POSTGRES_HOST');
  const database = required('POSTGRES_DATABASE');
  const user = required('POSTGRES_USERNAME');
  const password = env.POSTGRES_PASSWORD;
  if (!password) throw new Error('POSTGRES_PASSWORD is required for PQS database access');

  const port = env.POSTGRES_PORT ?? '5432';
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)
    throw new Error('POSTGRES_PORT must be an integer between 1 and 65535');

  return {
    host,
    database,
    user,
    password,
    port: Number(port),
    max: 10,
    statement_timeout: 30_000,
    connectionTimeoutMillis: 5_000,
  };
}
