import { expect, type Locator, type Page } from '@playwright/test';
import RowOps from '../../utils/rowOps';

const APP_PROVIDER_APP_INSTALLS_URL = 'http://app-provider.localhost:3000/app-installs';
const INSTALLS_API = 'http://app-provider.localhost:3000/api/app-installs';

export enum Status {
  Requested = 'Requested',
  Installed = 'Installed',
}

export enum Button {
  Accept = 'Accept',
  CancelInstallation = 'Cancel installation',
  CreateLicense = 'Create license',
  Reject = 'Reject',
}

export default class AppInstalls extends RowOps {
  private matchingPattern!: string | RegExp;

  constructor(page: Page) {
    super(page);
  }

  /**
   * The panel that shows the selected item's status and actions. It matches only while it shows
   * the item that `withRowMatching` matched, because the panel also shows the request metadata.
   */
  private detail = (): Locator =>
    this.page
      .getByRole('region', { name: 'Installation details' })
      .filter({ hasText: this.matchingPattern });

  /** Installation items are list items. Each shows its request metadata, which holds the test tag. */
  override findRowBy = (pattern: string | RegExp): Locator => {
    return this.page.getByRole('listitem').filter({ hasText: pattern });
  };

  /** Selects the matching item, so that the detail panel shows it. */
  override async withRowMatching(
    pattern: string | RegExp,
    withRow: (row: Locator) => Promise<void>,
  ): Promise<void> {
    this.matchingPattern = pattern;
    await super.withRowMatching(pattern, async (row) => {
      await row.getByRole('button').click();
      await withRow(row);
    });
  }

  public async goto(): Promise<void> {
    await this.page.goto(APP_PROVIDER_APP_INSTALLS_URL);
  }

  public async assertStatus(status: Status): Promise<void> {
    await expect(this.detail().getByText(status, { exact: true })).toBeVisible();
  }

  public async clickButton(button: Button): Promise<void> {
    await this.detail().getByRole('button', { name: button }).click();
  }

  /** Clicks a button, and waits until the backend answers the command. */
  public async submitCommand(button: Button): Promise<void> {
    const answer = this.page.waitForResponse((response) => response.request().method() === 'POST');
    await this.clickButton(button);
    await answer;
  }

  /** Checks that an action in the panel of the selected item is disabled. */
  public async assertButtonDisabled(button: Button): Promise<void> {
    await expect(this.detail().getByRole('button', { name: button })).toBeDisabled();
  }

  /**
   * Answers every read of the installations with the current list, as a query store that is behind the
   * ledger does. The returned function ends this.
   */
  public async holdInstallations(): Promise<() => Promise<void>> {
    const response = await this.page.request.get(INSTALLS_API);
    const json = await response.json();
    await this.page.route(INSTALLS_API, (route) => route.fulfill({ json }));
    return () => this.page.unroute(INSTALLS_API);
  }

  /** Waits until the page reads the installations again. */
  public async waitForInstallationsRead(): Promise<void> {
    await this.page.waitForResponse(INSTALLS_API);
  }

  public async assertLicenseCountIs(licenseCount: number): Promise<void> {
    await expect(
      this.detail().getByTestId('num-licenses'),
      `There should be ${licenseCount} license(s) for the AppInstall`,
    ).toHaveText(licenseCount.toString());
  }

  public async captureLicenseId(): Promise<string> {
    // wait for the success message to appear
    const success = this.page.getByText(/Success: Created License:/);
    await expect(success).toBeVisible();

    // read its textContent
    const fullText = await success.textContent();
    // e.g. "Success: Created License: 00a6f3cf…"

    // extract just the ID
    const match = fullText?.match(/Success: Created License: ([0-9a-f]+)/);
    const licenseId = match?.[1];
    expect(licenseId, 'license ID should parse').toBeTruthy();
    if (!licenseId) {
      throw new Error('license ID should parse');
    }
    console.log('Captured new LicenseId:', licenseId);

    await this.page.getByRole('button', { name: 'Close' }).click();

    return licenseId;
  }
}
