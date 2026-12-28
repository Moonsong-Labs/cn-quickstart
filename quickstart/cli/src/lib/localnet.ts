// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { CommandContext } from './context.ts';
import { definedEnv, loggedRun } from './exec.ts';
import { isMissing } from './fs.ts';
import type { Project } from './project.ts';

/** Git remote of the Splice LocalNet files. HTTPS works without a GitHub SSH key. */
const SPLICE_REPO = 'https://github.com/canton-network/splice.git';

/** Folder of the LocalNet files inside the Splice repository. */
const LOCALNET_SOURCE = 'cluster/compose/localnet';

/**
 * A Splice release tag such as `0.11.0`. It is one path segment, because it names a cache folder,
 * and a leading `-` never matches.
 */
const SPLICE_TAG = /^[0-9A-Za-z][0-9A-Za-z._-]*$/;

/** The parts of a command context that the LocalNet fetch reads. */
type FetchContext = Pick<CommandContext, 'io' | 'env' | 'dryRun' | 'runner'>;

/**
 * Cache folder for the LocalNet files of Splice `version`: `<projectDir>/.cache/splice-<version>/localnet`.
 * Does not check `version`. `spliceTagProblem` does that before a fetch.
 */
export function localnetCacheDir(projectDir: string, version: string): string {
  return join(projectDir, '.cache', `splice-${version}`, 'localnet');
}

/**
 * Why `version` cannot name a Splice tag to fetch, or null when it can.
 * Never throws, so `qs doctor` can report the reason.
 */
export function spliceTagProblem(version: string): string | null {
  if (version.length === 0) return 'SPLICE_VERSION is not set in .env.';
  if (!SPLICE_TAG.test(version)) return `SPLICE_VERSION '${version}' is not a Splice release tag.`;
  return null;
}

/**
 * Variables that point git at a repository. Git exports them to hooks, `rebase -x`, `bisect run`
 * and `!` aliases (an absolute `GIT_DIR` in a linked worktree), and `git -C` does not override them.
 */
const REPO_GIT_VARS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR',
];

/**
 * Caller environment without `REPO_GIT_VARS`, so the fetch and patch steps work only on the
 * directory they are given, never on the caller's repository. Other variables, such as proxy
 * and SSH settings, pass through.
 */
function gitEnv(env: Record<string, string | undefined>): Record<string, string> {
  const child = definedEnv(env);
  for (const name of REPO_GIT_VARS) delete child[name];
  return child;
}

/** Git commands that check out the LocalNet folder of the Splice tag `version` into `tmp`, shallow and sparse. */
function fetchSteps(tmp: string, version: string): string[][] {
  return [
    ['git', 'init', '--quiet', tmp],
    ['git', '-C', tmp, 'remote', 'add', 'origin', SPLICE_REPO],
    ['git', '-C', tmp, 'sparse-checkout', 'set', '--cone', LOCALNET_SOURCE],
    [
      'git',
      '-C',
      tmp,
      'fetch',
      '--depth',
      '1',
      '--filter=blob:none',
      'origin',
      `refs/tags/${version}`,
    ],
    ['git', '-C', tmp, 'checkout', '--quiet', '--detach', 'FETCH_HEAD'],
  ];
}

/** Git command that applies one patch file to the checked-out LocalNet folder inside `tmp`. */
function patchCmd(tmp: string, patchFile: string): string[] {
  return ['git', '-C', tmp, 'apply', `--directory=${LOCALNET_SOURCE}`, patchFile];
}

/**
 * List `*.patch` files in `patchesDir` in deterministic lexicographical order.
 * Returns an empty array when `patchesDir` does not exist.
 */
async function listPatchFiles(patchesDir: string): Promise<string[]> {
  let entries: Array<{ name: string; isFile(): boolean }>;
  try {
    entries = await readdir(patchesDir, { withFileTypes: true });
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.patch'))
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((name) => join(patchesDir, name));
}

/**
 * Stamp file next to a cached tree recording the patch inputs applied to it.
 * Stored beside `dest` so the cached directory itself stays byte-identical to upstream.
 */
function patchStampPath(dest: string): string {
  return `${dest}.patches`;
}

/**
 * Compute the deterministic patch fingerprint for `patches` as `<basename>:<git-blob-oid>\n` lines.
 * Each id is the Git blob hash of the raw bytes (`sha1("blob <len>\0<bytes>")`), the value
 * `git hash-object --no-filters` prints. Returns an empty string when there are no patches.
 */
export async function computePatchStamp(patches: readonly string[]): Promise<string> {
  const lines: string[] = [];
  for (const patchFile of patches) {
    const bytes = await readFile(patchFile);
    const oid = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
    lines.push(`${basename(patchFile)}:${oid}\n`);
  }
  return lines.join('');
}

/**
 * True when the cached LocalNet directory is missing or its recorded patch stamp differs
 * from the current `*.patch` files under `<modulesDir>/localnet-overrides/patches`.
 * An existing cache without a stamp file is treated as having an empty stamp, so an
 * unpatched cache stays warm until a patch is added.
 */
export async function localnetCacheStale(cacheDir: string, modulesDir: string): Promise<boolean> {
  try {
    await access(cacheDir);
  } catch (error) {
    if (isMissing(error)) return true;
    throw error;
  }
  const patches = await listPatchFiles(join(modulesDir, 'localnet-overrides', 'patches'));
  const expected = await computePatchStamp(patches);
  let recorded = '';
  try {
    recorded = await readFile(patchStampPath(cacheDir), 'utf8');
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  return recorded !== expected;
}

/**
 * Fetch the LocalNet folder of the Splice tag `SPLICE_VERSION` into the LocalNet directory of
 * `project`, and apply any patches from `<modulesDir>/localnet-overrides/patches/*.patch`.
 * The caller makes sure that the directory is the cache folder and that the version is a tag.
 * Returns the failing git exit status, or 0 when the cache folder was populated.
 * A failed patch throws loudly and leaves any existing cache folder untouched.
 */
async function fetchLocalnet(ctx: FetchContext, project: Project): Promise<number> {
  const version = project.settings.splice;
  const dest = project.settings.localnetDir;
  const destParent = dirname(dest);
  const patchesDir = join(project.settings.modulesDir, 'localnet-overrides', 'patches');
  ctx.io.note(`Fetching ${LOCALNET_SOURCE} from ${SPLICE_REPO} at ${version} to ${dest}\n`);
  if (ctx.dryRun) return 0;
  await mkdir(destParent, { recursive: true });
  /** Sparse checkout beside `dest`. Removed in `finally`, including when git or patching fails. */
  const tmp = await mkdtemp(join(destParent, '.qs-fetch-'));
  try {
    for (const cmd of fetchSteps(tmp, version)) {
      const status = await loggedRun(ctx.io, ctx.runner, cmd, {
        cwd: project.dir,
        env: gitEnv(ctx.env),
      });
      if (status !== 0) return status;
    }
    const source = join(tmp, LOCALNET_SOURCE);
    try {
      await access(source);
    } catch (error) {
      if (!isMissing(error)) throw error;
      throw new Error(`Checkout has no '${LOCALNET_SOURCE}' at ${version}. Left ${dest} in place.`);
    }
    const patches = await listPatchFiles(patchesDir);
    const stamp = await computePatchStamp(patches);
    for (const patchFile of patches) {
      const status = await loggedRun(ctx.io, ctx.runner, patchCmd(tmp, patchFile), {
        cwd: project.dir,
        env: gitEnv(ctx.env),
      });
      if (status !== 0) {
        throw new Error(
          `Patch '${basename(patchFile)}' failed to apply to localnet at ${version}.`,
        );
      }
    }
    // Move the old tree away in one step, because a partly deleted cache counts as current.
    // `finally` deletes it. If the second rename fails, the next run fetches again.
    try {
      await rename(dest, join(tmp, '.qs-old'));
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    await rename(source, dest);
    await writeFile(patchStampPath(dest), stamp);
    ctx.io.note(`Cached ${dest}\n`);
    return 0;
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

/**
 * True when the LocalNet directory Compose would read exists, whether it is the cache or an
 * explicit `LOCALNET_DIR`. Does not check that it is current: a cache whose patches changed
 * still counts. A cache path from a `SPLICE_VERSION` that is not a tag never counts, so callers
 * fall back to the project name instead of reading an unchecked path. Never fetches.
 * Errors other than a missing path propagate.
 */
export async function localnetPresent(project: Project): Promise<boolean> {
  if (!project.settings.localnetDirExplicit && spliceTagProblem(project.settings.splice) !== null) {
    return false;
  }
  try {
    await access(project.settings.localnetDir);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

/**
 * Make sure that the LocalNet cache of `SPLICE_VERSION` exists and matches the current override
 * patches before Compose runs. Does nothing when `LOCALNET_DIR` is set. Throws when
 * `SPLICE_VERSION` is not a Splice release tag, before any git command and even when a folder
 * already exists at its path. Fetches only when the cache is stale.
 */
export async function ensureLocalnet(ctx: FetchContext, project: Project): Promise<number> {
  if (project.settings.localnetDirExplicit) return 0;
  const problem = spliceTagProblem(project.settings.splice);
  if (problem !== null) throw new Error(problem);
  if (!(await localnetCacheStale(project.settings.localnetDir, project.settings.modulesDir))) {
    return 0;
  }
  return fetchLocalnet(ctx, project);
}
