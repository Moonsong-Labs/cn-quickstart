// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { compareVersions } from './docker.ts';

/** Where to install or update lnav. */
export const LNAV_DOWNLOADS = 'https://lnav.org/downloads';

/**
 * The oldest lnav that the filters in `config/lnav` work with. In 0.12, a filtered line also hides
 * the lines after it that have the same timestamp, so an error can go missing.
 */
const MIN_LNAV = '0.13.0';

/** The version `lnav -V` printed, and what is wrong with it, if anything. */
export type LnavVersion = { version: string; problem?: string };

/** Reads the output of `lnav -V`, which is `lnav 0.14.1`. */
export function checkLnav(output: string): LnavVersion {
  const version = /\d+(?:\.\d+)+/.exec(output)?.[0];
  if (version === undefined) return { version: '', problem: 'could not read the version' };
  if (compareVersions(version, MIN_LNAV) >= 0) return { version };
  return { version, problem: `${version} is older than ${MIN_LNAV} and can hide errors` };
}
