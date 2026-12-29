// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import type { ReactNode } from 'react';
import {
  DEFAULT_RENEWAL_TERMS,
  isPositiveFee,
  type RenewalTerms,
  toRenewRequest,
} from '../lifecycle/renewalTerms';
import type { LicenseRenewRequest } from '../openapi';
import { formatDuration, isLongerDuration, isPositiveDuration } from '../utils/duration';
import { formatCc } from '../utils/format';
import { Button } from './Button';
import { DescriptionItem, DescriptionList } from './DescriptionList';
import DurationInput from './DurationInput';
import { Input, Label } from './Form';

/**
 * The renewal terms and the button that sends them to the user. The caller holds the draft, so that
 * the edits survive when the form moves on the page.
 */
export function PaymentRequestForm({
  licenseNum,
  draft,
  onDraftChange,
  disabled,
  onRequest,
}: {
  licenseNum: number;
  /** The terms as edited, or `null` to show and send the defaults. */
  draft: RenewalTerms | null;
  onDraftChange: (draft: RenewalTerms | null) => void;
  disabled: boolean;
  onRequest: (request: LicenseRenewRequest) => void;
}) {
  const terms = draft ?? DEFAULT_RENEWAL_TERMS;
  const isEditing = draft !== null;
  const request = toRenewRequest(terms, licenseNum);
  const edit = (change: Partial<RenewalTerms>) => onDraftChange({ ...terms, ...change });

  return (
    <>
      <div className="@container rounded-xl border border-border p-5">
        <div className="mb-3 flex items-center justify-between gap-4">
          <h4 className="font-semibold">Renewal terms</h4>
          <button
            type="button"
            className="cursor-pointer text-sm font-medium text-primary underline hover:text-primary-hover"
            // Leaving the form restores the defaults, so an invalid value never hides.
            onClick={() => onDraftChange(isEditing ? null : DEFAULT_RENEWAL_TERMS)}
          >
            {isEditing ? 'Use default terms' : 'Edit terms'}
          </button>
        </div>
        {isEditing ? (
          <div className="grid grid-cols-1 gap-x-4 gap-y-2 @md:grid-cols-[10rem_1fr] @md:items-start @md:gap-y-4">
            <TermField
              id="renew-fee"
              label="Amount in CC"
              error={isPositiveFee(terms.fee) ? null : 'Enter an amount greater than zero.'}
            >
              <div className="w-30">
                <Input
                  id="renew-fee"
                  type="number"
                  min={0}
                  step="any"
                  value={terms.fee}
                  onChange={(e) => edit({ fee: e.target.value })}
                />
              </div>
            </TermField>
            <TermField
              id="renew-extension"
              label="Extension"
              error={durationError(terms.extension)}
            >
              <DurationInput
                id="renew-extension"
                units="dhm"
                value={terms.extension}
                onChange={(extension) => edit({ extension })}
              />
            </TermField>
            <TermField
              id="renew-prepare"
              label="Pay within"
              error={durationError(terms.payIn)}
            >
              <DurationInput
                id="renew-prepare"
                units="smhd"
                value={terms.payIn}
                onChange={(payIn) => edit({ payIn })}
              />
            </TermField>
            <TermField
              id="renew-settle"
              label="Renew within"
              error={renewInError(terms)}
            >
              <DurationInput
                id="renew-settle"
                units="smhd"
                value={terms.renewIn}
                onChange={(renewIn) => edit({ renewIn })}
              />
            </TermField>
          </div>
        ) : (
          <DescriptionList>
            <DescriptionItem term="Amount">{formatCc(Number(terms.fee))}</DescriptionItem>
            <DescriptionItem term="Extension">{formatDuration(terms.extension)}</DescriptionItem>
            <DescriptionItem term="Pay within">
              {formatDuration(terms.payIn)} of the request
            </DescriptionItem>
            <DescriptionItem term="Renew within">
              {formatDuration(terms.renewIn)} of the request
            </DescriptionItem>
          </DescriptionList>
        )}
      </div>
      <div className="mt-5">
        <Button
          variant="primary"
          disabled={disabled || request === null}
          onClick={() => request && onRequest(request)}
        >
          Request payment
        </Button>
      </div>
    </>
  );
}

function durationError(duration: string): string | null {
  return isPositiveDuration(duration) ? null : 'Enter a positive whole duration.';
}

function renewInError({ payIn, renewIn }: RenewalTerms): string | null {
  const error = durationError(renewIn);
  if (error || !isPositiveDuration(payIn) || isLongerDuration(renewIn, payIn)) return error;
  return 'Enter a longer time than the user has to pay.';
}

/** One term's label and control, with its error below. */
function TermField({
  id,
  label,
  error,
  children,
}: {
  /** The ID of the control. */
  id: string;
  label: string;
  error: string | null;
  children: ReactNode;
}) {
  return (
    <>
      <div className="@md:pt-2">
        <Label htmlFor={id}>{label}</Label>
      </div>
      <div>
        {children}
        {error && <p className="mt-1 text-sm text-danger">{error}</p>}
      </div>
    </>
  );
}
