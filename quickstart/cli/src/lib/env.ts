// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

/**
 * Parse dotenv text the same way `VersionFiles.kt` does.
 * Blank lines and lines whose trimmed form starts with `#` are skipped.
 * Each remaining line is split on the first `=`; both sides are trimmed, so `A=b=c` keeps `b=c`.
 * Lines with no `=` are ignored. A later line for the same key replaces the earlier value.
 */
export function parseDotEnv(text: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.length === 0 || line.startsWith('#')) continue;
    const index = line.indexOf('=');
    if (index === -1) continue;
    const key = line.slice(0, index).trim();
    /** Quotes are kept as literal characters. */
    const value = line.slice(index + 1).trim();
    values.set(key, value);
  }
  return values;
}

/**
 * Expand Make-style references in `value`.
 * `${NAME}` and `$(NAME)` are replaced by `lookup(NAME)`. An unknown name is the
 * lookup's concern; pass a function that returns an empty string for those.
 * `$$` is a literal `$`, so `$${NAME}` stays `${NAME}`. A bare `$NAME` is left
 * unchanged, because Make would only expand the first character. The text
 * `lookup` returns is not scanned again.
 */
export function expandEnvValue(value: string, lookup: (name: string) => string): string {
  /**
   * Fresh pattern on each call. A shared `/g` regex would lose its place when
   * `lookup` expands another value before this replacement finishes.
   */
  const pattern = /\$\$|\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$\(([A-Za-z_][A-Za-z0-9_]*)\)/g;
  return value.replace(pattern, (match, braced: string | undefined, parens: string | undefined) => {
    if (match === '$$') return '$';
    return lookup(braced ?? parens ?? '');
  });
}

/**
 * Replace `KEY=` lines in place and append any keys that were not already present, in entry order.
 * A line matches only when it starts with `KEY=` with no trim, so ` AUTH_MODE=` and `# AUTH_MODE=` stay untouched.
 * Every matching line is replaced, including duplicates, and a blank line in the middle is kept.
 * The result keeps the newline style of `existing` and ends with a newline, so a line that a
 * person appends later starts on its own line.
 */
export function upsertEnvFile(
  existing: string,
  entries: ReadonlyArray<readonly [string, string]>,
): string {
  const newline = existing.includes('\r\n') ? '\r\n' : '\n';
  const lines = existing.length === 0 ? [] : existing.replace(/\r?\n$/, '').split(/\r?\n/);
  const found = new Set<string>();
  const updated = lines.map((line) => {
    const entry = entries.find(([key]) => line.startsWith(`${key}=`));
    if (entry === undefined) return line;
    found.add(entry[0]);
    return `${entry[0]}=${entry[1]}`;
  });
  for (const [key, value] of entries) {
    if (!found.has(key)) updated.push(`${key}=${value}`);
  }
  return `${updated.join(newline)}${newline}`;
}
