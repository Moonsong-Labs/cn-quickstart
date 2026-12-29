// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import type React from 'react';
import { useEffect, useState } from 'react';
import { Badge } from '../components/Badge';
import { Button, type ButtonVariant } from '../components/Button';
import { DescriptionItem, DescriptionList } from '../components/DescriptionList';
import {
  ListDetail,
  ListDetailItem,
  restoreDetailFocus,
  TechnicalDetails,
  TurnBadge,
} from '../components/ListDetail';
import { Page } from '../components/Page';
import {
  type InstallAction,
  type InstallNote,
  type InstallStage,
  installStage,
} from '../lifecycle/installStage';
import type { Role } from '../lifecycle/role';
import { selectedItem } from '../lifecycle/selection';
import { useAppInstallStore } from '../stores/appInstallStore';
import { useUserStore } from '../stores/userStore';
import type { AppInstallUnified } from '../types';
import { partyHint } from '../utils/format';

const NOTE_TEXT: Record<InstallNote, string> = {
  acceptOrReject: 'Accept to create an installation for this user, or reject the request.',
  alreadyInstalled:
    'This user already has an installation. Cancel it before you accept a new request, or reject this one.',
  awaitingProvider: 'The App Provider accepts or rejects your request.',
  createLicenses: 'Create licenses for this user on this installation.',
  providerIssuesLicenses: 'The App Provider creates your licenses on this installation.',
};

const REQUEST_LINE: Partial<Record<InstallNote, string>> = {
  acceptOrReject: 'Waiting for you',
  alreadyInstalled: 'Already has an installation',
  awaitingProvider: 'Waiting for the App Provider',
};

const ACTION_LABEL: Record<InstallAction, string> = {
  accept: 'Accept',
  reject: 'Reject',
  createLicense: 'Create license',
  cancel: 'Cancel installation',
};

const ACTION_VARIANT: Record<InstallAction, ButtonVariant> = {
  accept: 'primary',
  createLicense: 'primary',
  reject: 'warning',
  cancel: 'danger',
};

/** The requests and installations the viewer can see, beside the selected one with its actions. */
const AppInstallsView: React.FC = () => {
  const { unifiedInstalls, fetchAll, accept, reject, createLicense, cancelInstall } =
    useAppInstallStore();
  const { user, loading, fetchUser } = useUserStore();
  const [picked, setPicked] = useState<AppInstallUnified | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    void fetchUser();
    void fetchAll();
    const intervalId = setInterval(() => {
      void fetchAll();
    }, 5000);
    return () => clearInterval(intervalId);
  }, [fetchUser, fetchAll]);

  if (!user) {
    return loading ? null : (
      <Page title="Installations">
        <p className="text-muted-foreground">Log in to see installations.</p>
      </Page>
    );
  }

  const viewer: Role = user.isAdmin ? 'provider' : 'user';
  const title = viewer === 'provider' ? 'Installations' : 'Applications';
  const selected = selectedItem(unifiedInstalls ?? [], picked);

  const submit = (action: InstallAction, item: AppInstallUnified) => {
    switch (action) {
      case 'accept':
        return accept(item.contractId, item.meta, {});
      case 'reject':
        return reject(item.contractId, {});
      case 'createLicense':
        return createLicense(item.contractId, {});
      case 'cancel':
        return cancelInstall(item.contractId, {});
    }
  };

  const run = async (action: InstallAction, item: AppInstallUnified) => {
    // The selection can follow only a picked item to the contract that replaces it.
    setPicked(item);
    setIsSubmitting(true);
    await submit(action, item);
    setIsSubmitting(false);
    restoreDetailFocus();
  };

  return (
    <Page title={title}>
      {unifiedInstalls === undefined ? (
        <p className="text-muted-foreground">Loading installations…</p>
      ) : selected === undefined ? (
        <>
          <p className="mb-1 font-medium">No installation requests yet.</p>
          <RequestHint />
        </>
      ) : (
        <ListDetail
          listLabel={title}
          detailLabel="Installation details"
          items={unifiedInstalls.map((item) => (
            <InstallListItem
              key={item.contractId}
              item={item}
              stage={installStage(item, unifiedInstalls, viewer)}
              viewer={viewer}
              isSelected={item.contractId === selected.contractId}
              onSelect={() => setPicked(item)}
            />
          ))}
          footer={<RequestHint />}
        >
          <InstallDetail
            item={selected}
            stage={installStage(selected, unifiedInstalls, viewer)}
            viewer={viewer}
            disabled={isSubmitting}
            onAction={(action) => run(action, selected)}
          />
        </ListDetail>
      )}
    </Page>
  );
};

const RequestHint: React.FC = () => (
  <p className="text-sm text-subtle-foreground">
    Run <code>make create-app-install-request</code> to submit a new request.
  </p>
);

interface InstallListItemProps {
  item: AppInstallUnified;
  stage: InstallStage;
  viewer: Role;
  isSelected: boolean;
  onSelect: () => void;
}

const InstallListItem: React.FC<InstallListItemProps> = ({
  item,
  stage,
  viewer,
  isSelected,
  onSelect,
}) => {
  const metaEntries = Object.entries(item.meta?.data ?? {});
  const line =
    stage.status === 'installed'
      ? `${item.numLicensesCreated} ${item.numLicensesCreated === 1 ? 'license' : 'licenses'}`
      : REQUEST_LINE[stage.note];

  return (
    <ListDetailItem
      title={partyHint(viewer === 'provider' ? item.user : item.provider)}
      badge={<StatusBadge status={stage.status} />}
      isSelected={isSelected}
      onSelect={onSelect}
    >
      <span className="block text-sm text-muted-foreground">{line}</span>
      {metaEntries.map(([key, value]) => (
        <span
          key={key}
          className="block truncate font-mono text-xs text-subtle-foreground"
        >
          {value}
        </span>
      ))}
    </ListDetailItem>
  );
};

interface InstallDetailProps {
  item: AppInstallUnified;
  stage: InstallStage;
  viewer: Role;
  /** True until the list shows the effect of the submitted command. */
  disabled: boolean;
  onAction: (action: InstallAction) => void;
}

const InstallDetail: React.FC<InstallDetailProps> = ({
  item,
  stage,
  viewer,
  disabled,
  onAction,
}) => {
  const metaEntries = Object.entries(item.meta?.data ?? {});

  return (
    <>
      <div className="flex items-center gap-3">
        <h2 className="text-2xl font-bold tracking-tight">
          {stage.status === 'requested' ? 'Installation request' : 'Installation'}
        </h2>
        <StatusBadge status={stage.status} />
      </div>

      <div className="mt-6">
        <DescriptionList>
          <DescriptionItem term={viewer === 'provider' ? 'User' : 'Provider'}>
            {partyHint(viewer === 'provider' ? item.user : item.provider)}
          </DescriptionItem>
          {stage.status === 'installed' && (
            <DescriptionItem
              term="Licenses"
              data-testid="num-licenses"
            >
              {item.numLicensesCreated}
            </DescriptionItem>
          )}
          {metaEntries.map(([key, value]) => (
            <DescriptionItem
              key={key}
              term={key}
              code
            >
              {value}
            </DescriptionItem>
          ))}
        </DescriptionList>
      </div>

      <div className="mt-6 border-t border-border pt-6">
        <h3 className="mb-3 text-xl font-bold">Next step</h3>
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
        {stage.actions.length > 0 && (
          <>
            <div className="mt-5 flex flex-wrap gap-3">
              {stage.actions.map((action) => (
                <Button
                  key={action}
                  variant={ACTION_VARIANT[action]}
                  disabled={disabled}
                  onClick={() => onAction(action)}
                >
                  {ACTION_LABEL[action]}
                </Button>
              ))}
            </div>
            <p className="mt-3 text-sm text-subtle-foreground">
              The app backend submits every action as the App Provider.
            </p>
          </>
        )}
      </div>

      <TechnicalDetails>
        <DescriptionList size="sm">
          <DescriptionItem
            term="Contract ID"
            code
          >
            {item.contractId}
          </DescriptionItem>
          <DescriptionItem
            term="Provider"
            code
          >
            {item.provider}
          </DescriptionItem>
          <DescriptionItem
            term="User"
            code
          >
            {item.user}
          </DescriptionItem>
        </DescriptionList>
      </TechnicalDetails>
    </>
  );
};

const StatusBadge: React.FC<{ status: InstallStage['status'] }> = ({ status }) =>
  status === 'requested' ? (
    <Badge tone="warning">Requested</Badge>
  ) : (
    <Badge tone="success">Installed</Badge>
  );

export default AppInstallsView;
