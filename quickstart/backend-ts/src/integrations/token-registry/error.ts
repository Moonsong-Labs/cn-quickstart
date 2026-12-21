// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

/**
 * A failed or unconfigured Token Registry. The message is written to the log, so it must not contain
 * response bodies or other upstream details. Those belong in the cause.
 */
export class TokenRegistryError extends Error {
  /** Sets the name that the log reports. */
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'TokenRegistryError';
  }
}
