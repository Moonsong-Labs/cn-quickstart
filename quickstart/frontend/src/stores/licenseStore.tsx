// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import type React from 'react';
import { createContext, useCallback, useContext, useRef, useState } from 'react';
import api from '../api';
import type {
  Client,
  CompleteLicenseRenewalRequest,
  License,
  LicenseRenewRequest,
  Metadata,
} from '../openapi.d.ts';
import { generateCommandId } from '../utils/commandId';
import { useWithErrorHandling } from '../utils/error';
import { refreshUntil } from '../utils/refreshUntil';
import { withRetryCommandId } from '../utils/retryCommandId';
import { useToast } from './toastStore';

/**
 * The core shape of the License-related application state.
 */
interface LicenseState {
  /** `undefined` until the first read succeeds. */
  licenses: License[] | undefined;
}

/**
 * Methods for retrieving and modifying License data throughout the application.
 */
interface LicenseContextType extends LicenseState {
  /** Resolves to the licenses, or to `undefined` when the request failed. */
  fetchLicenses: () => Promise<License[] | undefined>;
  /** Resolves to `true` when the payment was requested, and to `false` when the command failed. */
  renewLicense: (contractId: string, request: LicenseRenewRequest) => Promise<boolean>;
  expireLicense: (contractId: string, meta: Metadata) => Promise<void>;
  completeLicenseRenewal: (
    contractId: string,
    renewalRequestContractId: string,
    allocationContractId: string,
  ) => Promise<void>;
  withdrawLicenseRenewalRequest: (contractId: string) => Promise<void>;
}

function hasLicense(licenses: License[], contractId: string): boolean {
  return licenses.some((license) => license.contractId === contractId);
}

function renewalRequestIds(licenses: License[]): string[] {
  return licenses.flatMap((license) =>
    (license.renewalRequests ?? []).map((request) => request.contractId),
  );
}

const LicenseContext = createContext<LicenseContextType | undefined>(undefined);

/**
 * Provides shared License state and actions to manage Licenses and their renewals.
 */
export const LicenseProvider = ({ children }: { children: React.ReactNode }) => {
  const [licenses, setLicenses] = useState<License[]>();
  /** Command IDs of renewals whose outcome is unknown, by license contract ID. */
  const pendingRenewals = useRef(new Map<string, string>());
  const { displaySuccess } = useToast();
  const reportFetchLicenses = useWithErrorHandling('Fetching Licenses');
  const reportRenewLicense = useWithErrorHandling('Requesting Payment');
  const reportExpireLicense = useWithErrorHandling('Archiving License');
  const reportCompleteRenewal = useWithErrorHandling('Completing License Renewal');
  const reportWithdrawRenewal = useWithErrorHandling('Withdrawing Payment Request');

  /**
   * Fetches all Licenses from the backend, including any associated renewal requests.
   */
  const fetchLicenses = useCallback(
    () =>
      reportFetchLicenses(async () => {
        const client: Client = await api.getClient();
        const response = await client.listLicenses();
        setLicenses(response.data);
        return response.data;
      })(),
    [reportFetchLicenses],
  );

  /**
   * Requests a payment that renews a specific License, and refreshes the License list on success.
   */
  const renewLicense = useCallback(
    async (contractId: string, request: LicenseRenewRequest) => {
      const isRequested = await reportRenewLicense(async () => {
        const client: Client = await api.getClient();
        const known = new Set(renewalRequestIds(licenses ?? []));
        await withRetryCommandId(pendingRenewals.current, contractId, (commandId) =>
          client.renewLicense({ contractId, commandId }, request),
        );
        await refreshUntil(fetchLicenses, (current) =>
          renewalRequestIds(current.filter((license) => license.contractId === contractId)).some(
            (id) => !known.has(id),
          ),
        );
        displaySuccess('Payment requested');
        return true;
      })();
      return isRequested ?? false;
    },
    [reportRenewLicense, licenses, fetchLicenses, displaySuccess],
  );

  /**
   * Archives a specific expired License, and refreshes the License list on success.
   */
  const expireLicense = useCallback(
    (contractId: string, meta: Metadata) =>
      reportExpireLicense(async () => {
        const client: Client = await api.getClient();
        const commandId = generateCommandId();
        await client.expireLicense({ contractId, commandId }, { meta });
        await refreshUntil(fetchLicenses, (current) => !hasLicense(current, contractId));
        displaySuccess('License archived successfully');
      })(),
    [reportExpireLicense, fetchLicenses, displaySuccess],
  );

  /**
   * Completes the renewal flow after the renewal request has been paid.
   */
  const completeLicenseRenewal = useCallback(
    (contractId: string, renewalRequestContractId: string, allocationContractId: string) =>
      reportCompleteRenewal(async () => {
        const client: Client = await api.getClient();
        const commandId = generateCommandId();

        const request: CompleteLicenseRenewalRequest = {
          renewalRequestContractId: renewalRequestContractId,
          allocationContractId: allocationContractId,
        };

        await client.completeLicenseRenewal({ contractId, commandId }, request);
        await refreshUntil(fetchLicenses, (current) => !hasLicense(current, contractId));
        displaySuccess('License renewal completed successfully');
      })(),
    [reportCompleteRenewal, fetchLicenses, displaySuccess],
  );

  /**
   * Sends a request to withdraw a specific License renewal request.
   */
  const withdrawLicenseRenewalRequest = useCallback(
    (contractId: string) =>
      reportWithdrawRenewal(async () => {
        const client: Client = await api.getClient();
        const commandId = generateCommandId();
        await client.withdrawLicenseRenewalRequest({ contractId, commandId });
        await refreshUntil(
          fetchLicenses,
          (current) => !renewalRequestIds(current).includes(contractId),
        );
        displaySuccess('Payment request withdrawn');
      })(),
    [reportWithdrawRenewal, fetchLicenses, displaySuccess],
  );

  return (
    <LicenseContext.Provider
      value={{
        licenses,
        fetchLicenses,
        renewLicense,
        expireLicense,
        completeLicenseRenewal,
        withdrawLicenseRenewalRequest,
      }}
    >
      {children}
    </LicenseContext.Provider>
  );
};

/**
 * Hook for accessing License context within React components.
 */
export const useLicenseStore = () => {
  const context = useContext(LicenseContext);
  if (context === undefined) {
    throw new Error('useLicenseStore must be used within a LicenseProvider');
  }
  return context;
};
