// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

/** Services whose base URL the backend reads from `<name>_URL`, with HTTP allowed by `<name>_ALLOW_HTTP`. */
export type ServiceName = 'LEDGER_API' | 'SCAN' | 'TOKEN_REGISTRY';

/** What each service is needed for, named in the error when its URL is missing. */
const PURPOSE: Record<ServiceName, string> = {
  LEDGER_API: 'Ledger API access',
  SCAN: 'the rewards page',
  TOKEN_REGISTRY: 'Token Registry access',
};

/**
 * Reads a service's base URL from `<name>_URL`, keeping a reverse proxy path prefix and ending it in a slash so
 * that paths resolve below it. Refuses a missing or non-HTTP(S) URL, and one with credentials, a query or a
 * fragment. Plain HTTP is accepted only with `<name>_ALLOW_HTTP=true`, as on LocalNet.
 */
export function readServiceUrl(name: ServiceName, env: NodeJS.ProcessEnv = process.env): URL {
  /** `<name>_URL` without surrounding spaces. Empty or missing is refused. */
  const endpoint = env[`${name}_URL`]?.trim();
  if (!endpoint) throw new Error(`${name}_URL is required for ${PURPOSE[name]}`);

  /** The parsed URL, or null when the value is not a URL. */
  const url = URL.parse(endpoint);
  if (!url || !/^https?:\/\//i.test(endpoint))
    throw new Error(`${name}_URL must be an absolute HTTP or HTTPS URL`);
  if (url.username || url.password || endpoint.includes('?') || endpoint.includes('#'))
    throw new Error(`${name}_URL must not contain credentials, a query, or a fragment`);

  /** `'true'` allows plain HTTP. Defaults to `'false'`; any other value is refused. */
  const allowHttp = env[`${name}_ALLOW_HTTP`] ?? 'false';
  if (allowHttp !== 'true' && allowHttp !== 'false')
    throw new Error(`${name}_ALLOW_HTTP must be true or false`);
  if (url.protocol === 'http:' && allowHttp !== 'true')
    throw new Error(`${name}_URL must use HTTPS, or HTTP with ${name}_ALLOW_HTTP=true`);

  url.pathname = url.pathname.replace(/\/*$/, '/');
  return url;
}
