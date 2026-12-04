// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { access, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';
import type { CommandContext } from './context.ts';
import { definedEnv, loggedRun } from './exec.ts';
import type { Project } from './project.ts';

/** One row of `links.csv` after trimming and dropping comments. */
export type VendorRow = {
  /** Git remote, as written. HTTPS URLs work without a GitHub SSH key. */
  repo: string;
  /** Commit to check out. Fetched with depth 1. */
  sha: string;
  /** Path inside the remote repository, without a trailing slash. */
  source: string;
  /** Directory under the checkout that contains `<name>/<sha>`. */
  destDir: string;
  /** Last component of `source`. This is the name `qs vendor` selects on. */
  name: string;
};

/**
 * Commit column. A full SHA-1 (40) or SHA-256 (64) object id.
 * `git fetch` does not expand a short hash, so anything shorter is refused before git runs.
 * A leading `-` never matches.
 */
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * Parse `links.csv`. Blank lines and lines whose trim starts with `#` are skipped.
 * Each field is trimmed, a trailing `\r` is removed, and a trailing `/` is removed from the paths.
 * A row without four fields is skipped.
 */
export function parseLinks(text: string): VendorRow[] {
  /** Rows in file order. */
  const rows: VendorRow[] = [];
  for (const raw of text.split(/\r?\n/)) {
    /** Trimmed line. A comment or blank line is not a row. */
    const line = raw.trim();
    if (line.length === 0 || line.startsWith('#')) continue;
    /** Four fields. Extra commas are not expected; a short row is skipped. */
    const fields = line.split(',').map((field) => field.trim().replace(/\r$/, ''));
    /** Git remote URL. */
    const repo = fields[0];
    /** Full commit SHA to check out. */
    const sha = fields[1];
    /** Path inside the remote repository, without trailing slashes. */
    const source = fields[2]?.replace(/\/+$/, '');
    /** Relative destination parent inside the quickstart checkout, without trailing slashes. */
    const destDir = fields[3]?.replace(/\/+$/, '');
    if (!repo || !sha || !source || !destDir) continue;
    /** Last path component, which is the directory name at the destination. */
    const name = source.split('/').pop() ?? source;
    rows.push({ repo, sha, source, destDir, name });
  }
  return rows;
}

/**
 * Replace the commit SHA of the `links.csv` row named `name`, keeping comments,
 * blank lines, line endings, and every other row unchanged.
 * Throws when `name` is not found or `newSha` is not a full hex SHA.
 */
export function rewriteLinksSha(text: string, name: string, newSha: string): string {
  assertSha(newSha);
  /** Line ending to write back. Mixed files follow the first break that appears. */
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  /** True when `text` already ends with a newline, which the result keeps. */
  const trailing = /\r?\n$/.test(text);
  /** Lines without the terminator the split turned into a final empty element. */
  let lines = text.length === 0 ? [] : text.split(/\r?\n/);
  if (trailing && lines.at(-1) === '') lines = lines.slice(0, -1);
  /** True once at least one matching row has been rewritten. */
  let found = false;
  lines = lines.map((line) => {
    /** Trimmed line used to skip comments and blanks without altering formatting. */
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) return line;
    /** Raw comma-separated columns, keeping surrounding spaces for other columns. */
    const parts = line.split(',');
    if (parts.length < 4) return line;
    /** Normalized source path to check whether this row matches `name`. */
    const source = parts[2]?.trim().replace(/\/+$/, '') ?? '';
    /** Last path segment of `source`, matching `parseLinks`. */
    const rowName = source.split('/').pop() ?? source;
    if (rowName !== name) return line;
    found = true;
    /** Leading whitespace preserved before the SHA column. */
    const leading = /^\s*/.exec(parts[1] ?? '')?.[0] ?? '';
    /** Trailing whitespace preserved after the SHA column. */
    const trailingSpace = /\s*$/.exec(parts[1] ?? '')?.[0] ?? '';
    parts[1] = `${leading}${newSha}${trailingSpace}`;
    return parts.join(',');
  });
  if (!found) throw new Error(`No '${name}' row found in links.csv.`);
  /** Body without a trailing break. The original terminator is added back below. */
  const body = lines.join(newline);
  return trailing ? `${body}${newline}` : body;
}

/**
 * Refuse a commit that git could parse as an option, or that `git fetch` cannot resolve.
 * Throws when `sha` is not a full SHA-1 or SHA-256 object id.
 */
export function assertSha(sha: string): void {
  if (SHA.test(sha)) return;
  throw new Error(`Vendor commit '${sha}' is not a full hex sha.`);
}

/**
 * Refuse a path git or `rm` could treat as an option or as a traversal.
 * `value` must be relative, with no `..` segment and no leading `-`.
 */
export function assertRepoPath(label: string, value: string): void {
  if (value.startsWith('-') || value.startsWith('/') || value.split('/').includes('..')) {
    throw new Error(`Vendor ${label} '${value}' must be a relative path inside the repository.`);
  }
}

/**
 * Throw when `target` is not `root` and not a path inside it.
 * Comparison is on resolved paths, so `..` and absolute joins cannot slip past.
 */
export function assertInside(root: string, target: string): void {
  /** Resolved checkout. A trailing slash is added so a sibling prefix does not count. */
  const base = resolve(root);
  /** Resolved target. */
  const dest = resolve(target);
  if (dest === base || dest.startsWith(base + sep)) return;
  throw new Error(`Vendor path '${target}' escapes the checkout.`);
}

/** True when `error` is a missing path. Other failures propagate. */
function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

/**
 * Cache directory `<project>/<destDir>/<name>/<sha>` for `row`, without validating it.
 * Safe for reading settings; anything that fetches must call `vendorDest` instead.
 */
function cachePath(projectDir: string, row: VendorRow): string {
  return resolve(projectDir, row.destDir, row.name, row.sha);
}

/**
 * Validate `row` and compute its cache directory `<project>/<destDir>/<name>/<sha>`.
 * Throws when the SHA, remote URL, or paths are unsafe or leave `projectDir`.
 */
export function vendorDest(
  projectDir: string,
  row: VendorRow,
): { destParent: string; dest: string } {
  assertSha(row.sha);
  if (row.repo.startsWith('-')) {
    throw new Error(`Vendor repo '${row.repo}' must not be a git option.`);
  }
  assertRepoPath('source', row.source);
  assertRepoPath('destination', row.destDir);
  /** Parent directory holding per-commit checkouts for `row.name`. */
  const destParent = resolve(projectDir, row.destDir, row.name);
  /** Cache directory for this exact commit SHA. */
  const dest = join(destParent, row.sha);
  assertInside(projectDir, dest);
  return { destParent, dest };
}

/**
 * Read the `localnet` row from `<projectDir>/links.csv`, or null when the file or row is absent.
 * Any filesystem error other than ENOENT is rethrown.
 */
export function readLocalnetRow(projectDir: string): VendorRow | null {
  /** Raw contents of `links.csv`, or null when the checkout does not ship one. */
  let text: string;
  try {
    text = readFileSync(join(projectDir, 'links.csv'), 'utf8');
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
  return parseLinks(text).find((row) => row.name === 'localnet') ?? null;
}

/**
 * Cache directory for the pinned `localnet` commit in `<projectDir>/links.csv`,
 * or null when `links.csv` is absent or has no `localnet` row.
 * Does not validate the row, so a bad pin never stops a command from reading its settings.
 * `ensureLocalnet` and `qs doctor` report a bad pin instead.
 */
export function localnetCacheDir(projectDir: string): string | null {
  /** Pinned LocalNet entry from `links.csv`. */
  const row = readLocalnetRow(projectDir);
  if (row === null) return null;
  return cachePath(projectDir, row);
}

/**
 * Why the `localnet` row of `<projectDir>/links.csv` cannot be fetched, or null when it can.
 * A missing file or row is a problem too, because there is nothing to fetch.
 * Never throws, so `qs doctor` can report the reason.
 */
export function localnetPinProblem(projectDir: string): string | null {
  try {
    /** Pinned LocalNet entry from `links.csv`. */
    const row = readLocalnetRow(projectDir);
    if (row === null) return 'links.csv has no localnet row.';
    return rowProblem(projectDir, row);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** The `vendorDest` error for `row` as text, or null when the row is valid. Never throws. */
function rowProblem(projectDir: string, row: VendorRow): string | null {
  try {
    vendorDest(projectDir, row);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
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
  /** Defined caller variables, minus the repository pointers. */
  const child = definedEnv(env);
  for (const name of REPO_GIT_VARS) delete child[name];
  return child;
}

/** Git commands that perform a shallow sparse checkout of one `links.csv` row into `tmp`. */
function vendorGitSteps(tmp: string, repo: string, source: string, sha: string): string[][] {
  return [
    ['git', 'init', '--quiet', tmp],
    ['git', '-C', tmp, 'remote', 'add', 'origin', repo],
    ['git', '-C', tmp, 'sparse-checkout', 'set', '--cone', source],
    ['git', '-C', tmp, 'fetch', '--depth', '1', '--filter=blob:none', 'origin', sha],
    ['git', '-C', tmp, 'checkout', '--quiet', '--detach', 'FETCH_HEAD'],
  ];
}

/** Git command that applies one patch file to the checked-out `source` tree inside `tmp`. */
function vendorPatchCmd(tmp: string, source: string, patchFile: string): string[] {
  return ['git', '-C', tmp, 'apply', `--directory=${source}`, patchFile];
}

/**
 * List `*.patch` files in `patchesDir` in deterministic lexicographical order.
 * Returns an empty array when `patchesDir` does not exist.
 */
async function listPatchFiles(patchesDir: string): Promise<string[]> {
  /** Directory entries, or empty when no patches directory exists yet. */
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
  /** Formatted `<filename>:<oid>` lines in patch order. */
  const lines: string[] = [];
  for (const patchFile of patches) {
    /** Raw bytes of the patch file, hashed as a Git blob. */
    const bytes = await readFile(patchFile);
    /** Git blob object id for `bytes`. */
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
  /** Patch files currently configured for LocalNet, in deterministic lexicographical order. */
  const patches = await listPatchFiles(join(modulesDir, 'localnet-overrides', 'patches'));
  /** Fingerprint expected for the current patch directory. */
  const expected = await computePatchStamp(patches);
  /** Fingerprint recorded when `cacheDir` was last populated, or empty when absent. */
  let recorded = '';
  try {
    recorded = await readFile(patchStampPath(cacheDir), 'utf8');
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  return recorded !== expected;
}

/**
 * Replace `dest` with `source` on the same filesystem.
 * The old directory is moved aside first and put back when the new name cannot be moved in.
 * `source` is left in place when the replacement fails.
 */
async function replaceDest(
  dest: string,
  source: string,
  destParent: string,
  leafName: string,
): Promise<void> {
  /** Directory holding the previous `dest`, when one existed. Removed after a successful move. */
  let aside: string | undefined;
  /** True when `dest` is already there and has to be moved aside before the new tree takes its name. */
  let hadDest = false;
  try {
    await access(dest);
    hadDest = true;
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  if (hadDest) {
    aside = await mkdtemp(join(destParent, '.qs-vendor-old-'));
    try {
      await rename(dest, join(aside, leafName));
    } catch (error) {
      await rm(aside, { recursive: true, force: true });
      throw error;
    }
  }
  try {
    await rename(source, dest);
  } catch (error) {
    if (aside !== undefined) {
      await rm(dest, { recursive: true, force: true });
      await rename(join(aside, leafName), dest);
      await rm(aside, { recursive: true, force: true });
    }
    throw error;
  }
  if (aside !== undefined) await rm(aside, { recursive: true, force: true });
}

/**
 * Fetch one `links.csv` row into its commit-keyed cache directory and apply any patches
 * from `<modulesDir>/<name>-overrides/patches/*.patch`.
 * Returns the failing git exit status, or 0 when the cache directory was populated.
 * A failed patch throws loudly and leaves any existing cache directory untouched.
 */
export async function fetchVendorRow(
  ctx: CommandContext,
  projectDir: string,
  row: VendorRow,
  modulesDir?: string,
): Promise<number> {
  /** Validated cache parent and commit-keyed destination directory. */
  const { destParent, dest } = vendorDest(projectDir, row);
  /** Directory holding optional escape-hatch patches applied after checkout. */
  const patchesDir = join(
    modulesDir ?? join(projectDir, 'docker', 'modules'),
    `${row.name}-overrides`,
    'patches',
  );
  ctx.io.note(`Fetching ${row.source} from ${row.repo} at ${row.sha} to ${dest}\n`);
  if (ctx.dryRun) return 0;
  await mkdir(destParent, { recursive: true });
  /** Sparse checkout beside `dest`. Removed in `finally`, including when git or patching fails. */
  const tmp = await mkdtemp(join(destParent, '.qs-vendor-'));
  try {
    /** Git commands that sparsely fetch the pinned commit into `tmp`. */
    const steps = vendorGitSteps(tmp, row.repo, row.source, row.sha);
    for (const cmd of steps) {
      /** Status of this git command. Later commands are skipped after a failure. */
      const status = await loggedRun(ctx.io, ctx.runner, cmd, {
        cwd: projectDir,
        env: gitEnv(ctx.env),
      });
      if (status !== 0) return status;
    }
    /** Checked-out tree. It has to stay inside the temporary directory. */
    const source = join(tmp, row.source);
    assertInside(tmp, source);
    try {
      await access(source);
    } catch (error) {
      if (!isMissing(error)) throw error;
      throw new Error(`Checkout has no '${row.source}' at ${row.sha}. Left ${dest} in place.`);
    }
    /** Patches to apply in order before moving the tree into the cache. */
    const patches = await listPatchFiles(patchesDir);
    /** Fingerprint of `patches`, written beside `dest` after the tree lands. */
    const stamp = await computePatchStamp(patches);
    for (const patchFile of patches) {
      /** Status of `git apply`. Any failure aborts before touching `dest`. */
      const status = await loggedRun(
        ctx.io,
        ctx.runner,
        vendorPatchCmd(tmp, row.source, patchFile),
        {
          cwd: projectDir,
          env: gitEnv(ctx.env),
        },
      );
      if (status !== 0) {
        throw new Error(
          `Patch '${basename(patchFile)}' failed to apply to ${row.name} at ${row.sha}.`,
        );
      }
    }
    await replaceDest(dest, source, destParent, row.sha);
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
 * still counts. A cache path from an invalid `links.csv` row never counts, so callers fall back
 * to the project name instead of reading an unchecked path. Never fetches.
 * Errors other than a missing path propagate.
 */
export async function localnetPresent(project: Project): Promise<boolean> {
  if (!project.settings.localnetDirExplicit) {
    /** Pinned LocalNet entry. A missing row leaves the `<modules>/localnet` fallback to the check below. */
    const row = readLocalnetRow(project.dir);
    if (row !== null && rowProblem(project.dir, row) !== null) return false;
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
 * Ensure the cached LocalNet directory exists and matches the current override patches
 * before Compose runs. Does nothing when `LOCALNET_DIR` was explicitly overridden, or when
 * `links.csv` has no `localnet` entry. Throws on an invalid `localnet` row before the cache
 * is read, even when a directory already exists at its path. Fetches only when the cache is stale.
 */
export async function ensureLocalnet(ctx: CommandContext, project: Project): Promise<number> {
  if (project.settings.localnetDirExplicit) return 0;
  /** LocalNet row from `links.csv`. Absent in checkouts that bundle LocalNet without `links.csv`. */
  const row = readLocalnetRow(project.dir);
  if (row === null) return 0;
  vendorDest(project.dir, row);
  if (!(await localnetCacheStale(project.settings.localnetDir, project.settings.modulesDir))) {
    return 0;
  }
  return fetchVendorRow(ctx, project.dir, row, project.settings.modulesDir);
}
