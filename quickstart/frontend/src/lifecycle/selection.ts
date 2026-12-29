// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import type { License } from '../openapi';
import type { AppInstallUnified } from '../types';

/**
 * The item to show in the detail panel: the one the viewer picked while it exists. A command
 * replaces its contract, so the selection then follows the same user to the installation. Without a
 * match, the first item.
 */
export function selectedItem(
  items: readonly AppInstallUnified[],
  picked: AppInstallUnified | null,
): AppInstallUnified | undefined {
  return (
    items.find((item) => item.contractId === picked?.contractId) ??
    items.find(
      (item) =>
        item.status === 'INSTALL' &&
        item.user === picked?.user &&
        item.provider === picked?.provider,
    ) ??
    items[0]
  );
}

/**
 * The license to show in the detail panel: the one the viewer picked while it exists. A renewal
 * replaces the contract, so the selection then follows the number and the parties of the license.
 * Without a match, the first license.
 */
export function selectedLicense(
  licenses: readonly License[],
  picked: License | null,
): License | undefined {
  return (
    licenses.find((license) => license.contractId === picked?.contractId) ??
    licenses.find(
      (license) =>
        license.licenseNum === picked?.licenseNum &&
        license.user === picked?.user &&
        license.provider === picked?.provider,
    ) ??
    licenses[0]
  );
}
