// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import type { Role } from '../lifecycle/role';
import { Badge } from './Badge';

const DETAIL_ID = 'list-detail-panel';

/** Scrolls to the top of the panel if a pick would otherwise change nothing on the screen. */
function revealDetail() {
  const panel = document.getElementById(DETAIL_ID);
  if (!panel) return;
  const { top } = panel.getBoundingClientRect();
  if (top < 0 || top > window.innerHeight / 2) panel.scrollIntoView();
}

/**
 * Moves the focus to the panel when no element has it. A command disables or removes the button
 * that started it, and the browser then drops the focus.
 */
export function restoreDetailFocus() {
  if (document.activeElement === document.body) {
    document.getElementById(DETAIL_ID)?.focus({ preventScroll: true });
  }
}

/** A list beside a panel for the selected item. Below `lg`, the list sits above the panel. */
export function ListDetail({
  listLabel,
  detailLabel,
  items,
  footer,
  children,
}: {
  listLabel: string;
  detailLabel: string;
  /** The `ListDetailItem`s. */
  items: ReactNode;
  /** Text under the list. */
  footer?: ReactNode;
  /** The panel's content. */
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-8 lg:flex-row">
      <div className="shrink-0 border-b border-border pb-8 lg:sticky lg:top-8 lg:max-h-[calc(100vh-4rem)] lg:w-82 lg:self-start lg:overflow-y-auto lg:-m-1 lg:border-b-0 lg:p-1">
        <ul
          aria-label={listLabel}
          className="flex flex-col gap-2"
        >
          {items}
        </ul>
        {footer && <div className="mt-6">{footer}</div>}
      </div>
      <section
        id={DETAIL_ID}
        tabIndex={-1}
        aria-label={detailLabel}
        className="min-w-0 flex-1 scroll-mt-8 border-border outline-none lg:border-l lg:pl-8"
      >
        <div className="max-w-3xl">{children}</div>
      </section>
    </div>
  );
}

type ListDetailItemProps = Omit<
  ComponentPropsWithoutRef<'li'>,
  'className' | 'title' | 'onSelect'
> & {
  title: ReactNode;
  badge: ReactNode;
  isSelected: boolean;
  onSelect: () => void;
};

/** One selectable item of a `ListDetail`: a title with a badge, and the lines below it. */
export function ListDetailItem({
  title,
  badge,
  isSelected,
  onSelect,
  children,
  ...props
}: ListDetailItemProps) {
  return (
    <li {...props}>
      <button
        type="button"
        aria-current={isSelected ? 'true' : undefined}
        onClick={() => {
          onSelect();
          revealDetail();
        }}
        className={`flex w-full cursor-pointer items-start justify-between gap-3 rounded-lg border-l-4 px-4 py-3 text-left transition-colors ${
          isSelected
            ? 'border-primary bg-primary-subtle'
            : 'border-transparent bg-background hover:bg-muted-subtle'
        }`}
      >
        <span className="min-w-0">
          <span className="block truncate font-semibold">{title}</span>
          {children}
        </span>
        {badge}
      </button>
    </li>
  );
}

const ROLE_NAME: Record<Role, string> = {
  provider: 'the App Provider',
  user: 'the App User',
};

/** Says whose turn it is, from the viewer's side. */
export function TurnBadge({ turn, viewer }: { turn: Role; viewer: Role }) {
  return (
    <Badge
      shape="pill"
      tone={turn === viewer ? 'primary' : 'neutral'}
    >
      {turn === viewer ? 'Your turn' : `Waiting for ${ROLE_NAME[turn]}`}
    </Badge>
  );
}

/** The folded section at the end of a panel, for contract IDs and other raw data. */
export function TechnicalDetails({ children }: { children: ReactNode }) {
  return (
    <details className="mt-8 border-t border-border pt-5">
      <summary className="cursor-pointer font-semibold">Technical details</summary>
      <div className="mt-3">{children}</div>
    </details>
  );
}
