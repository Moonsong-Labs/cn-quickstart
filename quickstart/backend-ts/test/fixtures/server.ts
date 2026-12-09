// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { serve } from 'srvx';

/** HTTP server that a test started. */
export type TestServer = {
  /** Base URL with a trailing slash, for example `http://127.0.0.1:41234/`. */
  url: URL;
  port: number;
  /** Close the listener and every open connection. */
  stop(): Promise<void>;
};

/**
 * Serve `fetch` on a free port of `hostname`, `127.0.0.1` by default.
 * Resolves once the server listens, so `url` and `port` are final.
 */
export async function startServer(options: {
  fetch: (request: Request) => Response | Promise<Response>;
  hostname?: string;
}): Promise<TestServer> {
  const hostname = options.hostname ?? '127.0.0.1';
  const server = await serve({
    fetch: options.fetch,
    hostname,
    port: 0,
    silent: true,
    gracefulShutdown: false,
  }).ready();
  const address = server.node?.server?.address();
  if (!address || typeof address === 'string') throw new Error('Test server has no TCP address');
  const { port } = address;
  return {
    url: new URL(`http://${hostname}:${port}/`),
    port,
    stop: () => server.close(true),
  };
}
