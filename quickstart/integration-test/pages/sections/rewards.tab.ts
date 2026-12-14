// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { expect, type Page } from '@playwright/test';
import { REWARDS_URL } from '../../tests/global.ts';

/** The App Provider's Rewards page. */
export default class Rewards {
  page: Page;

  constructor(page: Page) {
    this.page = page;
  }

  /** Opens the page and waits for its explanation, which shows with either backend. */
  public async goto(): Promise<void> {
    await this.page.goto(REWARDS_URL);
    await expect(
      this.page.getByRole('heading', { name: 'How the App Provider earns' }),
    ).toBeVisible();
  }

  /**
   * Waits until the transactions table has a row for `step` with the App Provider's part in it. The page
   * refreshes every 10 seconds, and Scan lists a transaction a few seconds after it commits.
   */
  public async assertStep(
    step: string,
    role: 'Submitted' | 'Confirmed' | 'Observed',
  ): Promise<void> {
    const row = this.page
      .getByRole('row')
      .filter({ hasText: step })
      .filter({ hasText: role })
      .first();
    await expect(row).toBeVisible({ timeout: 60_000 });
  }

  /** Checks the notice that the Java backend shows instead of rewards. */
  public async assertNeedsTypeScriptBackend(): Promise<void> {
    await expect(this.page.getByText('Rewards need the TypeScript backend.')).toBeVisible();
  }
}
