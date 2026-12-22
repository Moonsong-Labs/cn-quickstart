// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { type Dirent, readFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { CommandContext } from './context.ts';
import { definedEnv, loggedRun } from './exec.ts';
import { isMissing } from './fs.ts';

/**
 * Read `sdk-version` from a `daml.yaml` body.
 * Comments are stripped and the first matching line wins.
 * Returns undefined when the key is absent.
 */
export function readSdkLine(text: string): string | undefined {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.split('#')[0]?.trim() ?? '';
    if (line.startsWith('sdk-version:')) return line.slice('sdk-version:'.length).trim();
  }
  return undefined;
}

/**
 * `sdk-version` from `daml/licensing/daml.yaml`.
 * Matches `VersionFiles.kt`: comments are stripped, and the first `sdk-version:` line wins.
 * Throws when the file or the key is missing.
 */
function damlSdkVersion(projectDir: string): string {
  const path = join(projectDir, 'daml', 'licensing', 'daml.yaml');
  const version = readSdkLine(readFileSync(path, 'utf8'));
  if (version === undefined) throw new Error('sdk-version not found in daml/licensing/daml.yaml');
  return version;
}

/**
 * Paths of `daml.yaml` files under `dir`.
 * `.daml` and `node_modules` are not entered. A missing `dir` returns an empty list.
 * Throws when a directory cannot be read, so a caller never acts on a partial list.
 */
export async function damlYamlFiles(dir: string): Promise<string[]> {
  const found: string[] = [];
  async function walk(current: string): Promise<void> {
    let entries: Dirent[];
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch (error) {
      if (isMissing(error)) return;
      throw error;
    }
    for (const entry of entries) {
      if (entry.name === '.daml' || entry.name === 'node_modules') continue;
      const path = join(current, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.name === 'daml.yaml') found.push(path);
    }
  }
  await walk(dir);
  return found;
}

/**
 * `dpm` executable for this environment.
 * `DPM_PATH`, when set and non-empty, replaces the `PATH` lookup. Otherwise the command is `dpm`.
 */
export function dpmExecutable(env: Record<string, string | undefined>): string {
  const configured = env.DPM_PATH;
  return configured !== undefined && configured.length > 0 ? configured : 'dpm';
}

/**
 * Build every Daml package with `dpm build --all`.
 * Runs in `daml/` and sets `DPM_SDK_VERSION` from `damlSdkVersion`.
 */
export async function dpmBuild(ctx: CommandContext, projectDir: string): Promise<number> {
  const version = damlSdkVersion(projectDir);
  return loggedRun(ctx.io, ctx.runner, [dpmExecutable(ctx.env), 'build', '--all'], {
    cwd: join(projectDir, 'daml'),
    env: { ...definedEnv(ctx.env), DPM_SDK_VERSION: version },
  });
}

/**
 * Run the licensing tests with `dpm test --package-root licensing-tests`.
 * Runs in `daml/` and sets `DPM_SDK_VERSION` from `damlSdkVersion`, as the Gradle task did.
 */
export async function dpmTest(ctx: CommandContext, projectDir: string): Promise<number> {
  const version = damlSdkVersion(projectDir);
  return loggedRun(
    ctx.io,
    ctx.runner,
    [dpmExecutable(ctx.env), 'test', '--package-root', 'licensing-tests'],
    {
      cwd: join(projectDir, 'daml'),
      env: { ...definedEnv(ctx.env), DPM_SDK_VERSION: version },
    },
  );
}
