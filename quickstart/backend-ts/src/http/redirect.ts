// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

/**
 * 302 response to `location`, which may be relative to the request.
 * Elysia's `redirect` calls `Response.redirect`, which throws for a relative URL on Node.js.
 */
export function redirectTo(location: string): Response {
  return new Response(null, { status: 302, headers: { location } });
}
