import { t } from 'elysia';

export const choiceMetadata = t.Object({ data: t.Optional(t.Record(t.String(), t.String())) });

/** Requires a nonblank command ID and passes the original value to the ledger. */
export const commandIdQuery = t.Object({ commandId: t.String({ pattern: '\\S' }) });

export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Checks that normalization cannot turn a malformed metadata map into an empty object. */
export function hasMetadataShape(value: unknown) {
  return isJsonObject(value) && (!('data' in value) || isJsonObject(value.data));
}
