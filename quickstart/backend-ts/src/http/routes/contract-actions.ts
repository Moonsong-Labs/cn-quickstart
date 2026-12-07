// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import type { OpenAPIV3 } from 'openapi-types';
import { actionProblem } from '../plugins/errors';

/** Uses one Elysia route per resource and documents each action at its public path. */
export function contractActions<Action extends string>(
  resourcePath: string,
  operations: Record<Action, OpenAPIV3.OperationObject>,
) {
  function match(contractAction: string) {
    const separator = contractAction.lastIndexOf(':');
    if (separator === -1) return undefined;
    const action = contractAction.slice(separator + 1);
    if (!Object.hasOwn(operations, action)) return undefined;
    return { action: action as Action, contractId: contractAction.slice(0, separator) };
  }

  function requireAction(contractAction: string) {
    const matched = match(contractAction);
    if (!matched) throw actionProblem(404, 'Not found');
    return matched;
  }

  return {
    route: `${resourcePath}/:contractAction` as const,
    paths: Object.fromEntries(
      Object.entries<OpenAPIV3.OperationObject>(operations).map(([action, operation]) => [
        `${resourcePath}/{contractId}:${action}`,
        { post: operation },
      ]),
    ),
    match,
    requireAction,
  };
}
