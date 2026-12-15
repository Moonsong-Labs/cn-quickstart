// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import type React from 'react';
import type { ReactNode } from 'react';
import { Badge } from '../components/Badge';
import { Page, PageBody } from '../components/Page';
import { Table, Td, Th } from '../components/Table';
import type { AppRewards, RewardActivity, RewardRound } from '../openapi.d.ts';
import { useRewards } from '../stores/rewardsStore';
import { formatDateTime } from '../utils/format';

/** Badge text and tone for each part the App Provider can play in a transaction. */
const ROLE: Record<
  RewardActivity['role'],
  { label: string; tone: 'success' | 'primary' | 'neutral' }
> = {
  submitted: { label: 'Submitted', tone: 'success' },
  confirmed: { label: 'Confirmed', tone: 'primary' },
  observed: { label: 'Observed', tone: 'neutral' },
};

/** Badge text and tone for each stage of a round. */
const ROUND: Record<
  RewardRound['status'],
  { label: string; tone: 'success' | 'primary' | 'neutral' | 'warning' }
> = {
  open: { label: 'Counting', tone: 'neutral' },
  closed: { label: 'Waiting for coupon', tone: 'warning' },
  coupon: { label: 'Coupon issued', tone: 'primary' },
  minted: { label: 'Minted', tone: 'success' },
  expired: { label: 'Coupon expired', tone: 'neutral' },
};

/** A byte count with thousands separators and a unit, such as `6,120 B`. */
function formatBytes(bytes: number): string {
  return `${bytes.toLocaleString()} B`;
}

/** A Canton Coin amount with two decimals and the `CC` unit. */
function formatCc(amount: string): string {
  return `${Number(amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} CC`;
}

/** A round length in words: whole minutes when it divides evenly, otherwise seconds. */
function formatRoundLength(seconds: number): string {
  if (seconds % 60 !== 0) return `${seconds} seconds`;
  const minutes = seconds / 60;
  return minutes === 1 ? '1 minute' : `${minutes} minutes`;
}

/**
 * The App Provider's Featured App Rewards: whether it can earn, which licensing transactions earned and why,
 * and how each round's traffic became Canton Coin. It refreshes while open. With the Java backend, which has
 * no rewards endpoint, it explains how to switch instead. The explanation of how earning works shows in every state.
 */
const RewardsView: React.FC = () => {
  /** Decides whether the page shows a notice or the loaded rewards. Refreshes every 10 seconds. */
  const state = useRewards();

  return (
    <Page
      title="Rewards"
      subtitle="Featured App Rewards for the App Provider"
    >
      <PageBody>
        <div className="flex max-w-6xl flex-col gap-10">
          {state.kind === 'unsupported' && (
            <Notice>
              <strong>Rewards need the TypeScript backend.</strong> Set <code>BACKEND=ts</code> in{' '}
              <code>quickstart/.env.local</code>, then run <code>pnpm qs stop</code> and{' '}
              <code>pnpm qs start</code>.
            </Notice>
          )}
          {state.kind === 'error' && <Notice>{state.message}</Notice>}
          {state.kind === 'ready' && <Summary rewards={state.rewards} />}
          <HowItWorks />
          {state.kind === 'ready' && (
            <>
              <ActivitySection rewards={state.rewards} />
              <RoundsSection rewards={state.rewards} />
            </>
          )}
        </div>
      </PageBody>
    </Page>
  );
};

/** A highlighted message at the top of the page, for a missing endpoint or a failed request. */
const Notice: React.FC<{ children: ReactNode }> = ({ children }) => (
  <p
    role="note"
    className="rounded-xl border border-warning bg-warning-subtle px-4 py-3 text-sm text-warning"
  >
    {children}
  </p>
);

/**
 * The Status tile's text. A network that doesn't pay by traffic needs recreating, which deletes its data. A
 * missing featured app right needs only a restart with rewards on.
 */
function rewardStatus({ featured, trafficBased }: AppRewards): { value: string; detail: string } {
  if (!trafficBased)
    return {
      value: 'Rewards not paid',
      detail:
        'This network does not pay by traffic. On LocalNet, recreate it, which deletes its data.',
    };
  if (!featured)
    return {
      value: 'Not featured',
      detail: 'Set APP_REWARDS=on, then stop and start Quickstart. Your data stays.',
    };
  return { value: 'Featured app', detail: 'Onboarding granted the featured app right.' };
}

/** Three tiles: whether the App Provider can earn, how long a round lasts, and the CC minted so far. */
const Summary: React.FC<{ rewards: AppRewards }> = ({ rewards }) => (
  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
    <Tile
      label="Status"
      {...rewardStatus(rewards)}
    />
    <Tile
      label="Round length"
      value={formatRoundLength(rewards.roundSeconds)}
      detail="Traffic is counted per round."
    />
    <Tile
      label="Minted"
      value={formatCc(rewards.mintedCc)}
      detail={`From the rounds below, in the last ${rewards.windowMinutes} minutes.`}
    />
  </div>
);

/** One summary figure with a label above it and a line of context below. */
const Tile: React.FC<{ label: string; value: string; detail: string }> = ({
  label,
  value,
  detail,
}) => (
  <div className="rounded-xl border border-border p-5">
    <p className="text-sm text-muted-foreground">{label}</p>
    <p className="mt-1 text-2xl font-bold tracking-tight">{value}</p>
    <p className="mt-1 text-sm text-muted-foreground">{detail}</p>
  </div>
);

/** The path from a transaction to Canton Coin, in four numbered steps. */
const HowItWorks: React.FC = () => (
  <Section
    title="How the App Provider earns"
    intro="The licensing Daml has no reward code. The network pays featured apps for the traffic of the transactions they take part in."
  >
    <ol className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <Step
        n={1}
        title="A transaction runs"
        text="Each licensing step is a transaction, and it uses network traffic, measured in bytes."
      />
      <Step
        n={2}
        title="Traffic is counted"
        text="Bytes count for the App Provider when it submits the transaction, or confirms it as a signatory."
      />
      <Step
        n={3}
        title="The round closes"
        text="The network issues one coupon for the App Provider's traffic in that round."
      />
      <Step
        n={4}
        title="The wallet mints it"
        text="The App Provider's validator turns the coupon into Canton Coin."
      />
    </ol>
  </Section>
);

/** One numbered step of `HowItWorks`. */
const Step: React.FC<{ n: number; title: string; text: string }> = ({ n, title, text }) => (
  <li className="rounded-xl bg-muted-subtle p-4">
    <span className="flex size-7 items-center justify-center rounded-full bg-primary text-sm font-semibold text-primary-foreground">
      {n}
    </span>
    <p className="mt-3 font-semibold">{title}</p>
    <p className="mt-1 text-sm text-muted-foreground">{text}</p>
  </li>
);

/**
 * The licensing transactions, newest first, with the App Provider's part in each and the traffic counted for it.
 * Observed transactions stay in the list with no traffic, to show which steps earn nothing.
 */
const ActivitySection: React.FC<{ rewards: AppRewards }> = ({ rewards }) => (
  <Section
    title="Licensing transactions"
    intro={`The last ${rewards.windowMinutes} minutes. Your transactions are private: Scan sees their traffic but not their contents, so the backend names each one from the App Provider's own ledger.`}
  >
    {rewards.activity.length === 0 ? (
      <Empty>
        No licensing transactions yet. Accept an install request or create a license, and it shows
        up here within a few seconds.
      </Empty>
    ) : (
      <Table>
        <thead>
          <tr>
            <Th>Time</Th>
            <Th>Step</Th>
            <Th>Submitted by</Th>
            <Th>App Provider</Th>
            <Th>Traffic counted</Th>
            <Th>Round</Th>
          </tr>
        </thead>
        <tbody>
          {rewards.activity.map((activity) => (
            <tr key={activity.updateId}>
              <Td overflow="nowrap">{formatDateTime(activity.recordTime)}</Td>
              <Td>{activity.action}</Td>
              <Td overflow="nowrap">{activity.submitter}</Td>
              <Td>
                <Badge tone={ROLE[activity.role].tone}>{ROLE[activity.role].label}</Badge>
              </Td>
              <Td overflow="nowrap">
                {activity.providerBytes === 0 ? (
                  <span className="text-muted-foreground">
                    {activity.role === 'observed' ? 'None' : 'Not counted *'}
                  </span>
                ) : (
                  formatBytes(activity.providerBytes)
                )}
              </Td>
              <Td overflow="nowrap">
                {activity.round ?? <span className="text-muted-foreground">-</span>}
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>
    )}
    <dl className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
      <Legend kind="submitted">The App Provider earns for all of the traffic.</Legend>
      <Legend kind="confirmed">
        Someone else submitted it. The featured apps that sign it share the traffic.
      </Legend>
      <Legend kind="observed">The App Provider only sees it, so it earns nothing.</Legend>
    </dl>
    {rewards.activity.some(
      (activity) => activity.role !== 'observed' && activity.providerBytes === 0,
    ) && (
      <p className="mt-3 text-sm text-muted-foreground">
        * A new network counts nothing in its first three rounds (0, 1 and 2), and a round counts
        nothing from before the app became featured.
      </p>
    )}
  </Section>
);

/** One entry of the role legend under the transactions table. */
const Legend: React.FC<{ kind: RewardActivity['role']; children: ReactNode }> = ({
  kind,
  children,
}) => (
  <div className="flex items-start gap-2">
    <dt>
      <Badge tone={ROLE[kind].tone}>{ROLE[kind].label}</Badge>
    </dt>
    <dd className="text-muted-foreground">{children}</dd>
  </div>
);

/** The rounds in which the App Provider had traffic, newest first, and the coupon each one produced. */
const RoundsSection: React.FC<{ rewards: AppRewards }> = ({ rewards }) => (
  <Section
    title="Rounds"
    intro="The validator also sends background transactions, and these earn too. So a round counts more traffic than the licensing steps alone."
  >
    {rewards.rounds.length === 0 ? (
      <Empty>
        No traffic counted for the App Provider yet. A new network counts nothing for its first
        three rounds.
      </Empty>
    ) : (
      <Table>
        <thead>
          <tr>
            <Th>Round</Th>
            <Th>Licensing traffic</Th>
            <Th>All traffic</Th>
            <Th>Status</Th>
            <Th>Reward</Th>
          </tr>
        </thead>
        <tbody>
          {rewards.rounds.map((round) => (
            <tr key={round.round}>
              <Td overflow="nowrap">{round.round}</Td>
              <Td overflow="nowrap">{formatBytes(round.licensingBytes)}</Td>
              <Td overflow="nowrap">{formatBytes(round.providerBytes)}</Td>
              <Td>
                <Badge tone={ROUND[round.status].tone}>{ROUND[round.status].label}</Badge>
              </Td>
              <Td overflow="nowrap">
                {round.amountCc ? (
                  <>
                    {formatCc(round.amountCc)}
                    {round.expiresAt && (
                      <span className="ml-2 text-muted-foreground">
                        expires {formatDateTime(round.expiresAt)}
                      </span>
                    )}
                  </>
                ) : (
                  <span className="text-muted-foreground">-</span>
                )}
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>
    )}
  </Section>
);

/** The line a section shows instead of an empty table. */
const Empty: React.FC<{ children: ReactNode }> = ({ children }) => (
  <p className="rounded-xl bg-muted-subtle px-4 py-3 text-sm text-muted-foreground">{children}</p>
);

/** A titled block of the page with one line of explanation above its content. */
const Section: React.FC<{ title: string; intro: string; children: ReactNode }> = ({
  title,
  intro,
  children,
}) => (
  <section>
    <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
    <p className="mt-1 mb-4 max-w-3xl text-muted-foreground">{intro}</p>
    {children}
  </section>
);

export default RewardsView;
