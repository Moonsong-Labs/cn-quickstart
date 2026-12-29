// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { expect, type Locator, type Page } from '@playwright/test';
import RowOps from '../../../utils/rowOps';
import Wallet from '../../wallet.page';
import ArchiveDialog from './archive.dialog';

const APP_PROVIDER_LICENSES_URL = 'http://app-provider.localhost:3000/licenses';

type LicenseSnapshot = {
  contractId: string;
  user: string;
  licenseNum: number;
  expiresAt: string;
  renewalRequests: { requestId: string }[];
};

/** The badges in the detail panel, for the license and for its payment requests. */
export enum Status {
  Active = 'Active',
  PaymentNotRequested = 'Payment not requested',
  PaymentDue = 'Payment due',
  Paid = 'Paid, renewal pending',
}

/** The actions in the detail panel. */
export enum Button {
  EditTerms = 'Edit terms',
  RequestPayment = 'Request payment',
  CompleteRenewal = 'Complete renewal',
  Archive = 'Archive license',
}

/** The Licenses page. Rows are the list items, and actions go to the detail panel of the selected one. */
export default class Licenses extends RowOps {
  archiveDialog: ArchiveDialog;
  private licenseId!: string;

  constructor(page: Page) {
    super(page);
    this.archiveDialog = new ArchiveDialog(page);
  }

  /** The detail panel. It matches only while it shows this license, because it holds the contract ID. */
  private detail = (licenseId: string = this.licenseId): Locator =>
    this.page
      .getByRole('region', { name: 'License details' })
      .filter({ has: this.page.getByTestId('license-contract-id').filter({ hasText: licenseId }) });

  /** Finds the list item of a license by its contract ID. */
  override findRowBy = (licenseId: string | RegExp): Locator => {
    return this.page
      .getByRole('list', { name: 'Licenses' })
      .locator(`li[data-contract-id="${licenseId}"]`);
  };

  /** Selects the license with this contract ID, so that the detail panel shows it. */
  override async withRowMatching(
    licenseId: string,
    withRow: (row: Locator) => Promise<void>,
  ): Promise<void> {
    this.licenseId = licenseId;
    await super.withRowMatching(licenseId, async (row) => {
      await row.getByRole('button').click();
      await withRow(row);
    });
  }

  /** Finds an action in the panel of the selected license. */
  button = (name: Button): Locator => {
    return this.detail().getByRole('button', { name, exact: true });
  };

  /** Clicks an action in the panel of the selected license. */
  public async clickButton(name: Button): Promise<void> {
    await this.button(name).click();
  }

  /** Checks a badge in the panel, by default of the license that `withRowMatching` selected. */
  public async assertStatus(status: Status, licenseId: string = this.licenseId): Promise<void> {
    await expect(this.detail(licenseId).getByText(status, { exact: true })).toBeVisible();
  }

  /** Checks that the panel has the focus, so that a keyboard user continues from it. */
  public async assertPanelFocused(): Promise<void> {
    await expect(this.page.getByRole('region', { name: 'License details' })).toBeFocused();
  }

  /** The ID of the license's only payment request, from the folded technical details. */
  public async getRequestId(): Promise<string> {
    const requestId = this.detail().getByTestId('renewal-request-id');
    await expect(requestId).toHaveText(/\S/);
    return (await requestId.textContent()) ?? '';
  }

  /** Opens the wallet that the Pay link leads to, in its new tab. */
  public async pay(): Promise<Wallet> {
    const link = this.detail().getByRole('link', { name: 'Pay', exact: true });
    const [newPage] = await Promise.all([this.page.waitForEvent('popup'), link.click()]);
    await newPage.waitForLoadState();
    return new Wallet(newPage);
  }

  /** Completes the paid renewal and returns the contract ID of the renewed license. */
  public async completeRenewal(): Promise<string> {
    const [response] = await Promise.all([
      this.page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname.endsWith(`/licenses/${this.licenseId}:complete-renewal`),
      ),
      this.clickButton(Button.CompleteRenewal),
    ]);
    expect(response.status()).toBe(200);
    const result: { licenseId: string } = await response.json();
    return result.licenseId;
  }

  public async goto(): Promise<void> {
    await this.page.goto(APP_PROVIDER_LICENSES_URL);
  }

  public async list(): Promise<LicenseSnapshot[]> {
    return this.page.evaluate(async () => {
      const response = await fetch('/api/licenses');
      if (!response.ok) throw new Error(`Listing licenses returned HTTP ${response.status}`);
      return (await response.json()) as LicenseSnapshot[];
    });
  }

  public async waitForURL(url: string | RegExp): Promise<void> {
    await this.page.waitForURL(url);
  }
}
