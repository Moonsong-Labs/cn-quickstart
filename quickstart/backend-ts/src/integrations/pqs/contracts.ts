import { ContractId, type TemplateOrInterface } from '@daml/types';
import type { Pool, QueryResultRow } from 'pg';

export interface Contract<T> {
  contractId: ContractId<T>;
  payload: T;
}

/** Classifies contract reads without exposing their underlying database or decoder error. */
export class PqsContractError extends Error {
  readonly operation: 'query' | 'decode';

  constructor(operation: 'query' | 'decode', message: string, cause: unknown) {
    super(message, { cause });
    this.name = 'PqsContractError';
    this.operation = operation;
  }
}

/**
 * Runs a PQS query and returns its rows. A failure rejects with `Failed to <action>` as a query
 * `PqsContractError`, which keeps the driver error as its cause.
 */
export async function queryPqs<R extends QueryResultRow>(
  pool: Pool,
  action: string,
  sql: string,
  values: unknown[],
): Promise<R[]> {
  try {
    return (await pool.query<R>(sql, values)).rows;
  } catch (cause) {
    throw new PqsContractError('query', `Failed to ${action}`, cause);
  }
}

interface ContractRow {
  contract_id: string;
  payload: unknown;
}

export function decodeContract<T extends object, K>(
  template: TemplateOrInterface<T, K>,
  row: ContractRow,
): Contract<T> {
  try {
    return {
      contractId: ContractId(template).decoder.runWithException(row.contract_id),
      payload: template.decoder.runWithException(row.payload),
    };
  } catch (cause) {
    throw new PqsContractError(
      'decode',
      `Failed to decode PQS contract ${row.contract_id} for ${template.templateId}`,
      cause,
    );
  }
}

/** Lists the active contracts of a template or interface. A failed query or an unreadable row rejects. */
export async function listActive<T extends object, K>(
  pool: Pool,
  template: TemplateOrInterface<T, K>,
): Promise<Contract<T>[]> {
  // PQS uses package names without the Ledger API's leading '#'.
  const name = template.templateId.replace(/^#/, '');
  const rows = await queryPqs<ContractRow>(
    pool,
    `list active PQS contracts for ${template.templateId}`,
    'SELECT contract_id, payload FROM active($1)',
    [name],
  );
  return rows.map((row) => decodeContract(template, row));
}

/**
 * Finds one active contract of a template or interface. Undefined when the ID is unknown, archived, or
 * belongs to another template. A failed query or an unreadable row rejects.
 */
export async function findActiveById<T extends object, K>(
  pool: Pool,
  template: TemplateOrInterface<T, K>,
  contractId: string,
): Promise<Contract<T> | undefined> {
  const name = template.templateId.replace(/^#/, '');
  const rows = await queryPqs<ContractRow>(
    pool,
    `find active PQS contract for ${template.templateId}`,
    'SELECT contract_id, payload FROM active($1) WHERE contract_id = $2',
    [name, contractId],
  );
  return rows[0] === undefined ? undefined : decodeContract(template, rows[0]);
}
