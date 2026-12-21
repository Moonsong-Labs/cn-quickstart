// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { parseDuration } from '../utils/duration';
import { Input, Select } from './Form';

/** A whole number and a time unit, as in `30d`. `id` labels the number input. */
export default function DurationInput({
  id,
  value,
  onChange,
  units,
}: {
  id: string;
  value?: string;
  onChange: (v: string) => void;
  units?: Map<string, string> | string;
}) {
  const parsed = parseDuration(value ?? '');
  const num = parsed?.value ?? 0;

  const defaultLabels: Record<string, string> = {
    s: 'seconds',
    m: 'minutes',
    h: 'hours',
    d: 'days',
  };

  let unitOptions: [string, string][];
  if (typeof units === 'string') {
    const seen = new Set<string>();
    unitOptions = [];
    for (const ch of units.split('')) {
      if (seen.has(ch)) continue;
      seen.add(ch);
      unitOptions.push([ch, defaultLabels[ch] ?? ch]);
    }
    if (unitOptions.length === 0) {
      unitOptions = Object.entries(defaultLabels);
    }
  } else if (units instanceof Map) {
    unitOptions = Array.from(units.entries());
  } else {
    unitOptions = Object.entries(defaultLabels);
  }

  // choose unit: use parsed value if valid, otherwise first entry key or 'd'
  const unit = parsed?.unit ?? unitOptions[0]?.[0] ?? 'd';

  return (
    <div className="flex items-center gap-2">
      <div className="w-30">
        <Input
          id={id}
          type="number"
          min={1}
          value={num}
          onChange={(e) => {
            const n = Number(e.target.value) || 0;
            onChange(`${n}${unit}`);
          }}
        />
      </div>
      <div className="w-30">
        <Select
          aria-label="Unit"
          value={unit}
          onChange={(e) => {
            const u = (e.target.value as string) || (unitOptions[0] ? unitOptions[0][0] : 'd');
            const n = Number(num) || 0;
            onChange(`${n}${u}`);
          }}
        >
          {unitOptions.map(([key, label]) => (
            <option
              key={key}
              value={key}
            >
              {label}
            </option>
          ))}
        </Select>
      </div>
    </div>
  );
}
