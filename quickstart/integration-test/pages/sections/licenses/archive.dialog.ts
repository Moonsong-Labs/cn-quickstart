// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import type { Locator, Page } from '@playwright/test';

/** The dialog that confirms the archive of a license. */
export default class ArchiveDialog {
  private dialog: Locator;

  constructor(page: Page) {
    this.dialog = page.getByRole('dialog', { name: 'Archive license' });
  }

  /** Fills the optional reason for the archive. */
  public async fillReason(reason: string): Promise<void> {
    await this.dialog.getByRole('textbox', { name: 'Reason' }).fill(reason);
  }

  /** Archives the license. */
  public async confirm(): Promise<void> {
    await this.dialog.getByRole('button', { name: 'Archive', exact: true }).click();
  }
}
