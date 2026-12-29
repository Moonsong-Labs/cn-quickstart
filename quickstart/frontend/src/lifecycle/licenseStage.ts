// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import type { License, LicenseRenewalRequest } from '../openapi';
import { hasPassed } from '../utils/deadline';
import type { Role } from './role';

/**
 * Where one payment request stands. `paid` means that the user reserved the fee in their wallet,
 * and the provider can collect it. `expired` means that the deadline passed first.
 */
export type PaymentStatus = 'due' | 'paid' | 'expired';

/** An action a viewer can take on one payment request. */
export type PaymentAction = 'pay' | 'completeRenewal' | 'withdraw';

/** A renewal request with its status and what the viewer can do with it. */
export interface PaymentRequest {
  request: LicenseRenewalRequest;
  status: PaymentStatus;
  /** The deadline of the next step: the payment until the user pays, then the renewal. */
  deadline: string;
  actions: PaymentAction[];
}

/** An action a viewer can take on the license itself. */
export type LicenseAction = 'requestPayment' | 'archive';

/** Why the license reads as it does. The view turns it into the sentence next to the license. */
export type LicenseNote =
  | 'requestPayment'
  | 'extendLicense'
  | 'awaitingPayment'
  | 'completeRenewal'
  | 'requestAgain'
  | 'withdrawOldRequest'
  | 'awaitingRequest'
  | 'nothingDue'
  | 'pay'
  | 'awaitingRenewal'
  | 'deadlineMissed'
  | 'reclaimPayment';

/** Where a license stands, who acts next, and what the viewer can do. */
export interface LicenseStage {
  status: 'active' | 'expired';
  /** The role that acts next, or `null` when nothing waits on anyone. */
  turn: Role | null;
  note: LicenseNote;
  actions: LicenseAction[];
  /**
   * The first request decides `turn` and `note`. Paid requests come first, the earliest deadline
   * before the others. Then come the due requests and the expired ones, each from the newest.
   */
  payments: PaymentRequest[];
}

/** Derives the stage of a license for a viewer. */
export function licenseStage(license: License, viewer: Role): LicenseStage {
  const status = hasPassed(license.expiresAt) ? 'expired' : 'active';
  const payments = paymentRequests(license.renewalRequests ?? [], viewer);
  const actions: LicenseAction[] = [];
  if (viewer === 'provider') actions.push('requestPayment');
  // Completing a payment request needs its license, so an open request blocks the archive.
  const isRenewalOpen = payments.some((payment) => payment.status !== 'expired');
  if (status === 'expired' && !isRenewalOpen) actions.push('archive');
  return { status, ...nextStep(status, payments, viewer), actions, payments };
}

function nextStep(
  status: LicenseStage['status'],
  payments: readonly PaymentRequest[],
  viewer: Role,
): Pick<LicenseStage, 'turn' | 'note'> {
  const isProvider = viewer === 'provider';
  const payment: PaymentRequest | undefined = payments[0];
  if (payment?.status === 'due') {
    return { turn: 'user', note: isProvider ? 'awaitingPayment' : 'pay' };
  }
  if (payment?.status === 'paid') {
    return { turn: 'provider', note: isProvider ? 'completeRenewal' : 'awaitingRenewal' };
  }
  const turn = status === 'expired' ? 'provider' : null;
  if (payment) {
    // Every request is expired here, because the others come first.
    if (isProvider) {
      return { turn, note: status === 'active' ? 'withdrawOldRequest' : 'requestAgain' };
    }
    if (payments.some(({ request }) => request.allocationCid)) {
      return { turn, note: 'reclaimPayment' };
    }
    return { turn, note: status === 'active' ? 'nothingDue' : 'deadlineMissed' };
  }
  if (status === 'expired') {
    return { turn, note: isProvider ? 'requestPayment' : 'awaitingRequest' };
  }
  return { turn, note: isProvider ? 'extendLicense' : 'nothingDue' };
}

const STATUS_ORDER: Record<PaymentStatus, number> = { paid: 0, due: 1, expired: 2 };

/** Sorts as `LicenseStage.payments` describes. */
function comparePayments(a: PaymentRequest, b: PaymentRequest): number {
  if (a.status !== b.status) return STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
  return a.status === 'paid'
    ? Date.parse(a.deadline) - Date.parse(b.deadline)
    : Date.parse(b.request.requestedAt) - Date.parse(a.request.requestedAt);
}

function paymentRequests(
  requests: readonly LicenseRenewalRequest[],
  viewer: Role,
): PaymentRequest[] {
  // The API repeats a request for each allocation that funds it. Any one of them can settle it.
  const unique = new Map(requests.map((request) => [request.contractId, request]));
  return [...unique.values()]
    .map((request) => paymentRequest(request, viewer))
    .sort(comparePayments);
}

function paymentRequest(request: LicenseRenewalRequest, viewer: Role): PaymentRequest {
  const deadline = request.allocationCid ? request.settleBefore : request.prepareUntil;
  const status = hasPassed(deadline) ? 'expired' : request.allocationCid ? 'paid' : 'due';
  return { request, status, deadline, actions: paymentActions(status, viewer) };
}

function paymentActions(status: PaymentStatus, viewer: Role): PaymentAction[] {
  if (viewer === 'user') return status === 'due' ? ['pay'] : [];
  return status === 'paid' ? ['completeRenewal', 'withdraw'] : ['withdraw'];
}
