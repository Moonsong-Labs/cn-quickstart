// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import type { Holding } from './wallet.ts';

/** Daml's `Decimal` has ten digits after the point. */
const DECIMALS = 10;

/** Adds Daml decimals exactly, in units of the last decimal place. */
export function totalUnits(amounts: string[]): bigint {
  return amounts.reduce((total, amount) => total + toUnits(amount), 0n);
}

function toUnits(amount: string): bigint {
  const [whole, fraction = ''] = amount.split('.');
  return BigInt(whole + fraction.padEnd(DECIMALS, '0'));
}

/** Picks the largest holdings until they cover the amount. Returns nothing when all are too little. */
export function selectHoldings(holdings: Holding[], amount: string): Holding[] | undefined {
  const target = toUnits(amount);
  const largestFirst = holdings
    .map((holding) => ({ holding, units: toUnits(holding.amount) }))
    .sort((a, b) => Number(b.units > a.units) - Number(b.units < a.units));
  const selected: Holding[] = [];
  let total = 0n;
  for (const { holding, units } of largestFirst) {
    if (total >= target) break;
    selected.push(holding);
    total += units;
  }
  return total >= target ? selected : undefined;
}

/** Shows units as a decimal without trailing zeros. */
export function formatUnits(units: bigint): string {
  const digits = units.toString().padStart(DECIMALS + 1, '0');
  const whole = BigInt(digits.slice(0, -DECIMALS)).toLocaleString('en-US');
  const fraction = digits.slice(-DECIMALS).replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole;
}
