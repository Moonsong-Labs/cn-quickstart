/**
 * 302 response to `location`, which may be relative to the request.
 * Elysia's `redirect` calls `Response.redirect`, which throws for a relative URL on Node.js.
 */
export function redirectTo(location: string): Response {
  return new Response(null, { status: 302, headers: { location } });
}
