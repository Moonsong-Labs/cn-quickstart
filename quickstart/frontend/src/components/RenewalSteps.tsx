// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

const STEPS = ['Invoice', 'Payment', 'Renewal'] as const;

type Step = (typeof STEPS)[number];

type Progress = 'done' | 'current' | 'upcoming';

const LABEL: Record<Progress, string> = {
  done: 'text-success',
  current: 'font-semibold text-primary',
  upcoming: 'text-muted-foreground',
};

const MARK: Record<Progress, string> = {
  done: 'border-primary bg-primary text-primary-foreground',
  current: 'border-primary',
  upcoming: 'border-border-strong',
};

/** The steps of a paid renewal, with the one that happens now. */
export function RenewalSteps({ current }: { current: Step }) {
  const currentIndex = STEPS.indexOf(current);
  return (
    <ol className="flex flex-wrap items-center gap-x-3 gap-y-2">
      {STEPS.map((step, index) => {
        const progress =
          index < currentIndex ? 'done' : index === currentIndex ? 'current' : 'upcoming';
        return (
          <li
            key={step}
            aria-current={progress === 'current' ? 'step' : undefined}
            className={`flex items-center gap-2 ${LABEL[progress]}`}
          >
            {index > 0 && (
              <span
                aria-hidden="true"
                className={`mr-1 h-0.5 w-6 sm:w-10 ${progress === 'upcoming' ? 'bg-border-strong' : 'bg-primary'}`}
              />
            )}
            <span
              aria-hidden="true"
              className={`flex size-6 items-center justify-center rounded-full border-2 ${MARK[progress]}`}
            >
              {progress === 'done' && (
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 12 12"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="m2.5 6.5 2.5 2.5 4.5-6" />
                </svg>
              )}
            </span>
            {step}
            {progress === 'done' && <span className="sr-only">done</span>}
          </li>
        );
      })}
    </ol>
  );
}
