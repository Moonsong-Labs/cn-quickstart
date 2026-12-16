// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { errorCodes } from '@canton-network/dapp-sdk';

/** Says what went wrong in words for the user, and what to do where that is known. */
export function describeError(error: unknown): string {
  const { code, data } = (error ?? {}) as { code?: unknown; data?: { code?: unknown } };
  if (code === errorCodes.provider.userRejectedRequest) return 'You rejected the request.';
  if (code === errorCodes.rpc.resourceUnavailable) {
    return 'The wallet did not answer in time. The payment can still go through if you approve it there.';
  }
  // A wallet passes the error of the user's node on as the data of its own error.
  if (data?.code === 'PACKAGE_NAMES_NOT_FOUND') {
    return 'Your node does not have the licensing package. Ask its operator to install it.';
  }
  return error instanceof Error ? error.message : String(error);
}
