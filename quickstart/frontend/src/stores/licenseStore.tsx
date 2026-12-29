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
import { type PendingCommand, submitWithRetryId } from '../utils/retryCommandId';
import { useToast } from './toastStore';

/**
 * The core shape of the License-related application state.
 */
interface LicenseState {
  /** `undefined` until the first query succeeds. */
  licenses: License[] | undefined;
}

/**
 * Methods for retrieving and modifying License data throughout the application.
 */
interface LicenseContextType extends LicenseState {
  /** Resolves to the licenses, or to `undefined` when the query failed. */
  fetchLicenses: () => Promise<License[] | undefined>;
  /** Resolves to `true` only when the payment was requested. */
  renewLicense: (contractId: string, request: LicenseRenewRequest) => Promise<boolean | undefined>;
  expireLicense: (contractId: string, meta: Metadata) => Promise<void>;
  /** Resolves to the contract ID of the renewed license, or to `undefined` when the command failed. */
  completeLicenseRenewal: (
    contractId: string,
    renewalRequestContractId: string,
    allocationContractId: string,
  ) => Promise<string | undefined>;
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
  /** Payment requests whose outcome is unknown, by license contract ID. */
  const pendingRenewals = useRef(new Map<string, PendingCommand>());
  const toast = useToast();
  const reportFetch = useWithErrorHandling('Fetching Licenses');
  const reportRenew = useWithErrorHandling('Requesting Payment');
  const reportArchive = useWithErrorHandling('Archiving License');
  const reportComplete = useWithErrorHandling('Completing License Renewal');
  const reportWithdraw = useWithErrorHandling('Withdrawing Payment Request');

  /**
   * Fetches all Licenses from the backend, including any associated renewal requests.
   */
  const fetchLicenses = useCallback(
    () =>
      reportFetch(async () => {
        const client: Client = await api.getClient();
        const response = await client.listLicenses();
        setLicenses(response.data);
        return response.data;
      })(),
    [reportFetch],
  );

  /**
   * Requests a payment that renews a specific License, and refreshes the License list on success.
   */
  const renewLicense = useCallback(
    (contractId: string, request: LicenseRenewRequest) =>
      reportRenew(async () => {
        const client: Client = await api.getClient();
        const requestIds = (current: License[]) =>
          renewalRequestIds(current.filter((license) => license.contractId === contractId));
        await submitWithRetryId({
          pending: pendingRenewals.current,
          key: contractId,
          listed: requestIds(licenses ?? []),
          submit: (commandId) => client.renewLicense({ contractId, commandId }, request),
          refreshUntilShown: (isShown) =>
            refreshUntil(fetchLicenses, (current) => isShown(requestIds(current))),
        });
        toast.displaySuccess('Payment requested');
        return true;
      })(),
    [reportRenew, licenses, fetchLicenses, toast],
  );

  /**
   * Archives a specific expired License, and refreshes the License list on success.
   */
  const expireLicense = useCallback(
    (contractId: string, meta: Metadata) =>
      reportArchive(async () => {
        const client: Client = await api.getClient();
        const commandId = generateCommandId();
        await client.expireLicense({ contractId, commandId }, { meta });
        await refreshUntil(fetchLicenses, (current) => !hasLicense(current, contractId));
        toast.displaySuccess('License archived successfully');
      })(),
    [reportArchive, fetchLicenses, toast],
  );

  /**
   * Completes the renewal flow after the renewal request has been paid.
   */
  const completeLicenseRenewal = useCallback(
    (contractId: string, renewalRequestContractId: string, allocationContractId: string) =>
      reportComplete(async () => {
        const client: Client = await api.getClient();
        const commandId = generateCommandId();

        const request: CompleteLicenseRenewalRequest = {
          renewalRequestContractId: renewalRequestContractId,
          allocationContractId: allocationContractId,
        };

        const response = await client.completeLicenseRenewal({ contractId, commandId }, request);
        await refreshUntil(fetchLicenses, (current) => !hasLicense(current, contractId));
        toast.displaySuccess('License renewal completed successfully');
        return response.data.licenseId;
      })(),
    [reportComplete, fetchLicenses, toast],
  );

  /**
   * Sends a request to withdraw a specific License renewal request.
   */
  const withdrawLicenseRenewalRequest = useCallback(
    (contractId: string) =>
      reportWithdraw(async () => {
        const client: Client = await api.getClient();
        const commandId = generateCommandId();
        await client.withdrawLicenseRenewalRequest({ contractId, commandId });
        await refreshUntil(
          fetchLicenses,
          (current) => !renewalRequestIds(current).includes(contractId),
        );
        toast.displaySuccess('Payment request withdrawn');
      })(),
    [reportWithdraw, fetchLicenses, toast],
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
