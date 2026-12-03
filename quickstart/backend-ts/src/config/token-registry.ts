// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

/** Reads the registry endpoint, preserving a reverse proxy path prefix if configured. */
export function readTokenRegistryUrl(env: NodeJS.ProcessEnv = process.env): URL {
  const endpoint = env.TOKEN_REGISTRY_URL?.trim();
  if (!endpoint) throw new Error('TOKEN_REGISTRY_URL is required for Token Registry access');

  const url = URL.parse(endpoint);
  if (!url || !/^https?:\/\//i.test(endpoint))
    throw new Error('TOKEN_REGISTRY_URL must be an absolute HTTP or HTTPS URL');
  if (url.username || url.password || endpoint.includes('?') || endpoint.includes('#'))
    throw new Error('TOKEN_REGISTRY_URL must not contain credentials, a query, or a fragment');

  url.pathname = url.pathname.replace(/\/*$/, '/');
  return url;
}
