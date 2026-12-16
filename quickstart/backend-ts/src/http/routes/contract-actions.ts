// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import type { OpenAPIV3 } from 'openapi-types';
import { actionProblem } from '../plugins/errors.ts';

type Params = { contractAction: string };
type Match<Action> = { action: Action; contractId: string; party?: string };

/** Shares one POST route per resource while documenting each public action separately. */
export function contractActions<Base extends string, Action extends string>(
  base: Base,
  operations: Record<Action, OpenAPIV3.OperationObject>,
) {
  // Elysia shares the request's params between parsing, authorization, and the handler.
  const matches = new WeakMap<Params, Match<Action> | null>();

  /** Split only the final colon so the ledger receives the original contract ID. */
  function match(params: Params): Match<Action> | null {
    const cached = matches.get(params);
    if (cached !== undefined) return cached;
    const value = params.contractAction;
    const separator = value.lastIndexOf(':');
    const action = value.slice(separator + 1);
    const result =
      separator !== -1 && Object.hasOwn(operations, action)
        ? { action: action as Action, contractId: value.slice(0, separator) }
        : null;
    matches.set(params, result);
    return result;
  }

  return {
    base,
    route: `${base}/:contractAction` as const,
    paths: Object.fromEntries(
      Object.entries<OpenAPIV3.OperationObject>(operations).map(([action, operation]) => [
        `${base}/{contractId}:${action}`,
        { post: operation },
      ]),
    ),
    match,
    /** Reject unsupported actions before running their authorization or validation. */
    requireAction(params: Params) {
      const result = match(params);
      if (!result) throw actionProblem(404, 'Not found');
      return result;
    },
  };
}

/** Reads JSON only. Any other body becomes null, so authorization runs before the body is rejected. */
export function parseActionBody({ request }: { request: Request }, contentType: string) {
  return contentType === 'application/json' ? request.json().catch(() => null) : null;
}
