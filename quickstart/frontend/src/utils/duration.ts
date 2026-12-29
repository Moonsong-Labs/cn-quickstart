// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

/** Parses a whole number followed by a duration unit, as in `20m`. */
export function parseDuration(duration: string) {
  const match = /^(\d+)([smhd])$/.exec(duration);
  return match ? { value: Number(match[1]), unit: match[2] } : undefined;
}

/** Checks whether the duration has a positive, finite value. */
export function isPositiveDuration(duration: string): boolean {
  const parsed = parseDuration(duration);
  return parsed !== undefined && Number.isFinite(parsed.value) && parsed.value > 0;
}

const UNIT_SECONDS: Record<string, number> = { s: 1, m: 60, h: 3_600, d: 86_400 };

function seconds(duration: string): number {
  const parsed = parseDuration(duration);
  return parsed ? parsed.value * UNIT_SECONDS[parsed.unit] : Number.NaN;
}

/** Compares two durations, also in different units. False when one of them is not valid. */
export function isLongerDuration(duration: string, other: string): boolean {
  return seconds(duration) > seconds(other);
}

const UNIT_NAME: Record<string, string> = { s: 'second', m: 'minute', h: 'hour', d: 'day' };

/** Writes a duration in words, as in `20 minutes`. Returns any other text as it is. */
export function formatDuration(duration: string): string {
  const parsed = parseDuration(duration);
  if (!parsed) return duration;
  return `${parsed.value} ${UNIT_NAME[parsed.unit]}${parsed.value === 1 ? '' : 's'}`;
}

export function toISO_8601(duration: string): string {
  const parsed = parseDuration(duration);
  if (!parsed) throw new Error(`Invalid duration format: ${duration}`);

  const { value, unit } = parsed;

  switch (unit) {
    case 's':
      return `PT${value}S`;
    case 'm':
      return `PT${value}M`;
    case 'h':
      return `PT${value}H`;
    case 'd':
      return `P${value}D`;
    default:
      throw new Error(`Unknown duration unit: ${unit}`);
  }
}
