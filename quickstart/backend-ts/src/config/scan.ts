// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

/**
 * Reads the Scan base URL from `SCAN_URL`, keeping a reverse proxy path prefix. The client adds
 * `api/scan/...` to it. Scan answers without authentication, so plain HTTP is accepted only with
 * `SCAN_ALLOW_HTTP=true`, as on LocalNet.
 */
export function readScanUrl(env: NodeJS.ProcessEnv = process.env): URL {
  /** `SCAN_URL` without surrounding spaces. Empty or missing is refused. */
  const endpoint = env.SCAN_URL?.trim();
  if (!endpoint) throw new Error('SCAN_URL is required for the rewards page');

  /** The parsed URL, or null when `SCAN_URL` is not a URL. */
  const url = URL.parse(endpoint);
  if (!url || !/^https?:\/\//i.test(endpoint))
    throw new Error('SCAN_URL must be an absolute HTTP or HTTPS URL');
  if (url.username || url.password || endpoint.includes('?') || endpoint.includes('#'))
    throw new Error('SCAN_URL must not contain credentials, a query, or a fragment');

  /** `'true'` allows plain HTTP. Defaults to `'false'`; any other value is refused. */
  const allowHttp = env.SCAN_ALLOW_HTTP ?? 'false';
  if (allowHttp !== 'true' && allowHttp !== 'false')
    throw new Error('SCAN_ALLOW_HTTP must be true or false');
  if (url.protocol === 'http:' && allowHttp !== 'true')
    throw new Error('SCAN_URL must use HTTPS, or HTTP with SCAN_ALLOW_HTTP=true');

  url.pathname = url.pathname.replace(/\/*$/, '/');
  return url;
}
