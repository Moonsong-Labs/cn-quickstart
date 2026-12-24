// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import type React from 'react';
import { type ReactNode, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArchiveLicenseDialog } from '../components/ArchiveLicenseDialog';
import { Badge } from '../components/Badge';
import { Button, ButtonLink } from '../components/Button';
import { DescriptionItem, DescriptionList } from '../components/DescriptionList';
import {
  ListDetail,
  ListDetailItem,
  restoreDetailFocus,
  TechnicalDetails,
  TurnBadge,
} from '../components/ListDetail';
import { Page, PageBody } from '../components/Page';
import { PaymentRequestForm } from '../components/PaymentRequestForm';
import { RenewalSteps } from '../components/RenewalSteps';
import {
  type LicenseNote,
  type LicenseStage,
  licenseStage,
  type PaymentAction,
  type PaymentRequest,
  type PaymentStatus,
} from '../lifecycle/licenseStage';
import type { RenewalTerms } from '../lifecycle/renewalTerms';
import type { Role } from '../lifecycle/role';
import { selectedLicense } from '../lifecycle/selection';
import type { License, LicenseRenewalRequest, LicenseRenewRequest } from '../openapi.d.ts';
import { useLicenseStore } from '../stores/licenseStore';
import { useUserStore } from '../stores/userStore';
import { formatCc, formatDateTime, formatExtension, partyHint } from '../utils/format';

const DEFAULT_WALLET_URL = 'http://wallet.localhost:2000';

const NOTE_TEXT: Record<LicenseNote, string> = {
  requestPayment:
    'A license is active only for the time that the App User pays for, so a new license starts expired. Request a payment to activate this license.',
  extendLicense: 'The license is active. Request a payment to extend it.',
  awaitingPayment:
    'The App User approves the payment in their Splice wallet. Then you complete the renewal.',
  completeRenewal:
    'The App User reserved the payment. Complete the renewal to collect it and to extend the license.',
  requestAgain:
    'The deadline passed before the renewal was complete. Withdraw the old request, and request a new payment.',
  withdrawOldRequest:
    'The license is active. You can withdraw the old request, or request a payment to extend the license.',
  awaitingRequest:
    'A license is active only for the time that you pay for, so a new license starts expired. The App Provider sends you a payment request to activate this license.',
  nothingDue: 'The license is active, and no payment is due.',
  pay: 'Approve the payment in your Splice wallet. Then the App Provider collects it and renews the license, before the same deadline.',
  awaitingRenewal: 'You reserved the payment. The App Provider collects it and renews the license.',
  deadlineMissed:
    'The deadline passed, so you cannot pay this request. The App Provider can send a new one.',
  reclaimPayment:
    'The App Provider did not collect your payment before the deadline. You can withdraw the reserved CC in your Splice wallet.',
};

const PAYMENT_STATUS: Record<
  PaymentStatus,
  { label: string; tone: 'warning' | 'success' | 'neutral' }
> = {
  due: { label: 'Payment due', tone: 'warning' },
  paid: { label: 'Paid, renewal pending', tone: 'success' },
  expired: { label: 'Payment request expired', tone: 'neutral' },
};

const PROVIDER_SIGNER =
  'The backend submits this action for your party, and your validator node signs it.';

/** The licenses the viewer can see, beside the selected license with its renewal and actions. */
const LicensesView: React.FC = () => {
  const {
    licenses,
    fetchLicenses,
    renewLicense,
    expireLicense,
    completeLicenseRenewal,
    withdrawLicenseRenewalRequest,
  } = useLicenseStore();
  const { user, loading, fetchUser } = useUserStore();
  const [pickedUuid, setPickedUuid] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    void fetchUser();
    void fetchLicenses();
    const intervalId = setInterval(() => {
      void fetchLicenses();
    }, 5000);
    return () => clearInterval(intervalId);
  }, [fetchUser, fetchLicenses]);

  const selected = selectedLicense(licenses ?? [], pickedUuid);
  // Keep the shown license selected when a refresh puts another one first.
  if (selected && selected.uuid !== pickedUuid) setPickedUuid(selected.uuid);

  if (!user) {
    return loading ? null : (
      <PageBody>
        <p className="text-muted-foreground">Log in to see licenses.</p>
      </PageBody>
    );
  }

  const viewer: Role = user.isAdmin ? 'provider' : 'user';

  const submit = async <T,>(command: Promise<T>): Promise<T> => {
    setIsSubmitting(true);
    const result = await command;
    setIsSubmitting(false);
    restoreDetailFocus();
    return result;
  };

  return (
    <Page
      title="Licenses"
      subtitle="Licensing Demo"
    >
      {licenses === undefined ? (
        <PageBody>
          <p className="text-muted-foreground">Loading licenses…</p>
        </PageBody>
      ) : selected === undefined ? (
        <PageBody>
          <p className="mb-1 font-medium">No licenses yet.</p>
          <p className="text-sm text-subtle-foreground">
            {viewer === 'provider' ? (
              <>
                Create a license on an installation in{' '}
                <Link
                  to="/app-installs"
                  className="focus-ring font-medium text-primary underline hover:text-primary-hover"
                >
                  Installations
                </Link>
                .
              </>
            ) : (
              'The App Provider creates your licenses.'
            )}
          </p>
        </PageBody>
      ) : (
        <ListDetail
          listLabel="Licenses"
          detailLabel="License details"
          items={licenses.map((license) => (
            <LicenseListItem
              key={license.uuid}
              license={license}
              stage={licenseStage(license, viewer)}
              viewer={viewer}
              isSelected={license.uuid === selected.uuid}
              onSelect={() => setPickedUuid(license.uuid)}
            />
          ))}
        >
          <LicenseDetail
            key={selected.uuid}
            license={selected}
            stage={licenseStage(selected, viewer)}
            viewer={viewer}
            walletUrl={user.walletUrl || DEFAULT_WALLET_URL}
            disabled={isSubmitting}
            onRequestPayment={(request) => submit(renewLicense(selected.contractId, request))}
            onCompleteRenewal={({ contractId, allocationCid }) => {
              if (allocationCid) {
                void submit(completeLicenseRenewal(selected.contractId, contractId, allocationCid));
              }
            }}
            onWithdraw={({ contractId }) => submit(withdrawLicenseRenewalRequest(contractId))}
            onArchive={(description) =>
              submit(
                expireLicense(selected.contractId, { data: description ? { description } : {} }),
              )
            }
          />
        </ListDetail>
      )}
    </Page>
  );
};

interface LicenseListItemProps {
  license: License;
  stage: LicenseStage;
  viewer: Role;
  isSelected: boolean;
  onSelect: () => void;
}

const LicenseListItem: React.FC<LicenseListItemProps> = ({
  license,
  stage,
  viewer,
  isSelected,
  onSelect,
}) => (
  <ListDetailItem
    title={`License #${license.licenseNum}`}
    badge={<LicenseBadge status={stage.status} />}
    isSelected={isSelected}
    onSelect={onSelect}
    data-contract-id={license.contractId}
  >
    {viewer === 'provider' && (
      <span className="block truncate text-sm">{partyHint(license.user)}</span>
    )}
    <span className="block text-sm text-muted-foreground">{listLine(license, stage)}</span>
  </ListDetailItem>
);

function listLine(license: License, { status, payments }: LicenseStage): string {
  const payment: PaymentRequest | undefined = payments[0];
  if (status === 'active' && (!payment || payment.status === 'expired')) {
    return `Expires ${formatDateTime(license.expiresAt)}`;
  }
  return payment ? PAYMENT_STATUS[payment.status].label : 'Payment not requested';
}

interface LicenseDetailProps {
  license: License;
  stage: LicenseStage;
  viewer: Role;
  walletUrl: string;
  /** True while a command is in flight. */
  disabled: boolean;
  /** Resolves to `true` when the payment was requested. */
  onRequestPayment: (request: LicenseRenewRequest) => Promise<boolean>;
  onCompleteRenewal: (request: LicenseRenewalRequest) => void;
  onWithdraw: (request: LicenseRenewalRequest) => void;
  onArchive: (reason: string) => void;
}

const LicenseDetail: React.FC<LicenseDetailProps> = ({
  license,
  stage,
  viewer,
  walletUrl,
  disabled,
  onRequestPayment,
  onCompleteRenewal,
  onWithdraw,
  onArchive,
}) => {
  const [isArchiving, setIsArchiving] = useState(false);
  // The form's state is here, because a refresh of the license can move the form on the page.
  const [draftTerms, setDraftTerms] = useState<RenewalTerms | null>(null);
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [payment, ...otherPayments] = stage.payments;
  const isRenewalOpen = payment !== undefined && payment.status !== 'expired';

  const paymentActions = (item: PaymentRequest) => (
    <PaymentActions
      payment={item}
      walletUrl={walletUrl}
      disabled={disabled}
      onCompleteRenewal={onCompleteRenewal}
      onWithdraw={onWithdraw}
    />
  );

  const requestPayment = async (request: LicenseRenewRequest) => {
    if (!(await onRequestPayment(request))) return;
    setDraftTerms(null);
    setIsFormOpen(false);
  };

  const paymentRequestForm = (
    <>
      <PaymentRequestForm
        licenseNum={license.licenseNum}
        draft={draftTerms}
        onDraftChange={(draft) => {
          setDraftTerms(draft);
          // Keeps the edits in view if a new request folds the form.
          setIsFormOpen(true);
        }}
        disabled={disabled}
        onRequest={requestPayment}
      />
      <SignerNote>
        The App User gets the payment request in their Splice wallet. {PROVIDER_SIGNER}
      </SignerNote>
    </>
  );

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-3xl font-bold tracking-tight">License #{license.licenseNum}</h2>
        <LicenseBadge status={stage.status} />
      </div>

      <div className="mt-6">
        <DescriptionList>
          <DescriptionItem term={viewer === 'provider' ? 'User' : 'Provider'}>
            {partyHint(viewer === 'provider' ? license.user : license.provider)}
          </DescriptionItem>
          <DescriptionItem term={stage.status === 'active' ? 'Expires on' : 'Expired on'}>
            {formatDateTime(license.expiresAt)}
          </DescriptionItem>
        </DescriptionList>
      </div>

      <DetailSection title="Renewal">
        <div className="mb-4">
          {payment ? (
            <PaymentBadge status={payment.status} />
          ) : (
            stage.status === 'expired' && <Badge tone="neutral">Payment not requested</Badge>
          )}
        </div>
        <p>
          {stage.turn !== null && (
            <span className="mr-2">
              <TurnBadge
                turn={stage.turn}
                viewer={viewer}
              />
            </span>
          )}
          {NOTE_TEXT[stage.note]}
        </p>
        {isRenewalOpen && (
          <div className="mt-5">
            <RenewalSteps current={payment.status === 'due' ? 'Payment' : 'Renewal'} />
          </div>
        )}
        {payment && (
          <>
            <div className="mt-5">
              <PaymentTerms payment={payment} />
            </div>
            {paymentActions(payment)}
          </>
        )}
        {stage.actions.includes('requestPayment') &&
          (isRenewalOpen ? (
            <details
              className="mt-6"
              open={isFormOpen}
              onToggle={(e) => setIsFormOpen(e.currentTarget.open)}
            >
              <summary className="focus-ring cursor-pointer font-medium">
                Request another payment
              </summary>
              <div className="mt-4">{paymentRequestForm}</div>
            </details>
          ) : (
            <div className="mt-6">{paymentRequestForm}</div>
          ))}
      </DetailSection>

      {otherPayments.length > 0 && (
        <DetailSection title="Other payment requests">
          <ul className="flex flex-col gap-4">
            {otherPayments.map((item) => (
              <li
                key={item.request.contractId}
                className="rounded-xl border border-border p-5"
              >
                <div className="mb-4 flex flex-wrap items-center gap-3">
                  <PaymentBadge status={item.status} />
                  <span className="text-sm text-muted-foreground">
                    Requested {formatDateTime(item.request.requestedAt)}
                  </span>
                </div>
                <PaymentTerms payment={item} />
                {paymentActions(item)}
              </li>
            ))}
          </ul>
        </DetailSection>
      )}

      {stage.actions.includes('archive') && (
        <DetailSection title="Archive">
          <p>Archive an expired license that nobody will renew.</p>
          <div className="mt-5">
            <Button
              variant="danger"
              disabled={disabled}
              onClick={() => setIsArchiving(true)}
            >
              Archive license
            </Button>
          </div>
          <SignerNote>
            {viewer === 'provider'
              ? PROVIDER_SIGNER
              : 'The backend submits this action for the App Provider at your request, and the validator node of the App Provider signs it.'}
          </SignerNote>
          {isArchiving && (
            <ArchiveLicenseDialog
              licenseNum={license.licenseNum}
              user={partyHint(license.user)}
              onClose={() => setIsArchiving(false)}
              onArchive={(reason) => {
                setIsArchiving(false);
                onArchive(reason);
              }}
            />
          )}
        </DetailSection>
      )}

      <TechnicalDetails>
        <DescriptionList size="sm">
          <DescriptionItem
            term="Contract ID"
            code
            data-testid="license-contract-id"
          >
            {license.contractId}
          </DescriptionItem>
          <DescriptionItem
            term="License UUID"
            code
          >
            {license.uuid}
          </DescriptionItem>
          <DescriptionItem
            term="Provider"
            code
          >
            {license.provider}
          </DescriptionItem>
          <DescriptionItem
            term="User"
            code
          >
            {license.user}
          </DescriptionItem>
        </DescriptionList>
        {stage.payments.map(({ request }) => (
          <div
            key={request.contractId}
            className="mt-6"
          >
            <h3 className="mb-2 text-sm font-semibold">
              Payment request of {formatDateTime(request.requestedAt)}
            </h3>
            <DescriptionList size="sm">
              <DescriptionItem
                term="Request ID"
                code
                data-testid="renewal-request-id"
              >
                {request.requestId}
              </DescriptionItem>
              <DescriptionItem
                term="Contract ID"
                code
              >
                {request.contractId}
              </DescriptionItem>
              {request.allocationCid && (
                <DescriptionItem
                  term="Allocation contract ID"
                  code
                >
                  {request.allocationCid}
                </DescriptionItem>
              )}
              <DescriptionItem term="Description">{request.description}</DescriptionItem>
            </DescriptionList>
          </div>
        ))}
      </TechnicalDetails>
    </>
  );
};

const DetailSection: React.FC<{ title: string; children: ReactNode }> = ({ title, children }) => (
  <section className="mt-6 border-t border-border pt-6">
    <h3 className="mb-3 text-xl font-bold">{title}</h3>
    {children}
  </section>
);

/** The line under an action that says who signs it. */
const SignerNote: React.FC<{ children: ReactNode }> = ({ children }) => (
  <p className="mt-3 text-sm text-subtle-foreground">{children}</p>
);

const DEADLINE_TERM: Record<PaymentStatus, string> = {
  due: 'Pay before',
  paid: 'Renew before',
  expired: 'Deadline passed',
};

const PaymentTerms: React.FC<{ payment: PaymentRequest }> = ({ payment: { request, status } }) => (
  <DescriptionList>
    <DescriptionItem term="Amount">
      <strong>{formatCc(request.licenseFeeAmount)}</strong>
    </DescriptionItem>
    <DescriptionItem term="Extension">
      {formatExtension(request.licenseExtensionDuration)}
    </DescriptionItem>
    <DescriptionItem term={DEADLINE_TERM[status]}>
      {formatDateTime(request.settleBefore)}
    </DescriptionItem>
  </DescriptionList>
);

interface PaymentActionsProps {
  payment: PaymentRequest;
  walletUrl: string;
  disabled: boolean;
  onCompleteRenewal: (request: LicenseRenewalRequest) => void;
  onWithdraw: (request: LicenseRenewalRequest) => void;
}

const PaymentActions: React.FC<PaymentActionsProps> = ({
  payment: { request, actions },
  walletUrl,
  disabled,
  onCompleteRenewal,
  onWithdraw,
}) => {
  if (actions.length === 0) return null;

  const button: Record<PaymentAction, ReactNode> = {
    pay: (
      <ButtonLink
        key="pay"
        variant="primary"
        size="lg"
        href={`${walletUrl}/allocations`}
        target="_blank"
        rel="noopener"
      >
        Pay
      </ButtonLink>
    ),
    completeRenewal: (
      <Button
        key="completeRenewal"
        variant="primary"
        size="lg"
        disabled={disabled}
        onClick={() => onCompleteRenewal(request)}
      >
        Complete renewal
      </Button>
    ),
    withdraw: (
      <Button
        key="withdraw"
        variant="danger"
        size="lg"
        disabled={disabled}
        onClick={() => onWithdraw(request)}
      >
        Withdraw request
      </Button>
    ),
  };

  return (
    <>
      <div className="mt-5 flex flex-wrap gap-3">{actions.map((action) => button[action])}</div>
      <SignerNote>
        {actions.includes('pay')
          ? 'Your Splice wallet opens in a new tab, and you approve the payment there. The App Provider cannot approve it for you.'
          : PROVIDER_SIGNER}
      </SignerNote>
    </>
  );
};

const LicenseBadge: React.FC<{ status: LicenseStage['status'] }> = ({ status }) =>
  status === 'active' ? (
    <Badge tone="success">Active</Badge>
  ) : (
    <Badge tone="neutral">Expired</Badge>
  );

const PaymentBadge: React.FC<{ status: PaymentStatus }> = ({ status }) => (
  <Badge tone={PAYMENT_STATUS[status].tone}>{PAYMENT_STATUS[status].label}</Badge>
);

export default LicensesView;
