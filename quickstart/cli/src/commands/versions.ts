// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { randomUUID } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { access, cp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Command } from 'commander';
import type { CommandContext } from '../lib/context.ts';
import { compareVersions } from '../lib/docker.ts';
import { parseDotEnv } from '../lib/env.ts';
import { definedEnv, loggedRun } from '../lib/exec.ts';
import { assertSha, readLocalnetRow, rewriteLinksSha } from '../lib/localnet.ts';
import { projectFromContext } from '../lib/project.ts';
import { askYesNo, EndOfInputError } from '../lib/prompts.ts';
import type { CommandDeps } from '../lib/register.ts';
import { warn } from '../lib/style.ts';

/** What `qs versions sync` should do beyond printing the versions. */
export type SyncOptions = {
  /** Network name used in `docs.<network>.global.canton.network`. Defaults to `dev` at the command. */
  network: string;
  /** Create the git tag `splice-<version>` when true. */
  tag: boolean;
  /** Replace an existing tag of that name. Without this, an existing tag is an error. */
  force: boolean;
  /** Copy vendored DARs from a sibling `splice` checkout. */
  copy: boolean;
};

/**
 * Read `sdk-version` from a `daml.yaml` body.
 * Comments are stripped and the first matching line wins, as `damlSdkVersion` does.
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
 * Replace every `sdk-version:` line and leave the rest of the file untouched.
 * A file that uses CRLF keeps CRLF, including a trailing newline.
 */
export function rewriteSdkVersion(text: string, version: string): string {
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/^(\s*sdk-version:\s*).*$/, `$1${version}`))
    .join(newline);
}

/**
 * Version written into `.env`, `daml.yaml`, and a git tag.
 * A pre-release or build suffix is allowed. Anything else, including a newline, is refused.
 */
const PUBLISHED_VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

/**
 * Throw when `value` is not a version this command will write.
 * `kind` is the label in the error, such as `Splice version`.
 */
function requireVersion(kind: string, value: string): void {
  if (PUBLISHED_VERSION.test(value)) return;
  throw new Error(`Refusing ${kind} ${JSON.stringify(value)}. Expected a version like 0.5.0.`);
}

function spliceTag(version: string): string {
  return `splice-${version}`;
}

function spliceTagMessage(version: string): string {
  return `Works against Canton Network version running ${version}`;
}

/**
 * Replace `KEY=` lines and keep the file's own newline style.
 * A trailing newline stays. CRLF stays CRLF. A missing key is appended.
 * A file with no trailing newline is still written without one.
 */
export function rewriteEnvAssignment(text: string, key: string, value: string): string {
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const trailing = /\r?\n$/.test(text);
  /** Lines without the terminator the split turned into a final empty element. */
  let lines = text.length === 0 ? [] : text.split(/\r?\n/);
  if (trailing && lines.at(-1) === '') lines = lines.slice(0, -1);
  let found = false;
  lines = lines.map((line) => {
    if (!line.startsWith(`${key}=`)) return line;
    found = true;
    return `${key}=${value}`;
  });
  if (!found) lines.push(`${key}=${value}`);
  const body = lines.join(newline);
  return trailing ? `${body}${newline}` : body;
}

/**
 * Point the checkout at the Splice version published for `network`.
 * `SPLICE_VERSION` in `.env` is written with no prompt. The SDK version from that Splice
 * release's `daml.yaml` is fetched and printed. `sdk-version` is rewritten only in manifests
 * whose pin differs, and only after a yes. A manifest that already matches is left untouched,
 * including its comments. An empty answer, `n`, or end of input skips that SDK rewrite.
 * `SPLICE_VERSION` is still written, and a Splice bump still updates the localnet commit in
 * `links.csv`. When every pin already matches, this does not ask and does not rewrite.
 * `DAML_RUNTIME_VERSION` is left as it is, because it is the ledger API proto version.
 * `--dry-run` fetches, prints the pins that differ without asking, and writes nothing.
 * An existing tag without `--force`, and a missing sibling checkout for `--copy`, are refused
 * before any of those writes.
 */
export async function runVersionsSync(ctx: CommandContext, options: SyncOptions): Promise<number> {
  const project = projectFromContext(ctx);
  const published = await publishedVersion(ctx, options.network);
  requireVersion('Splice version', published.version);
  const sdk = await publishedSdk(ctx, published.version);
  requireVersion('SDK version', sdk);
  ctx.io.note(`Splice ${published.version} (migration ${published.migration})\n`);
  ctx.io.note(`SDK ${sdk}\n`);
  /** Persisted Splice pin in `.env`, so an environment override cannot hide a bump. */
  const previousSplice = parseDotEnv(await readFile(join(project.dir, '.env'), 'utf8')).get(
    'SPLICE_VERSION',
  );
  const localnetRow = previousSplice !== published.version ? readLocalnetRow(project.dir) : null;
  /** New Splice tag commit SHA for `links.csv`, resolved before any file is written. */
  const nextLocalnetSha =
    localnetRow !== null
      ? await publishedSpliceCommit(ctx, project.dir, localnetRow.repo, published.version)
      : undefined;
  /** Checked before any write, and only on a real run. */
  let tagExists = false;
  if (options.tag && !ctx.dryRun) {
    tagExists = await tagExistsAt(ctx, project.dir, published.version);
    if (tagExists && !options.force) {
      throw new Error(
        `Tag ${spliceTag(published.version)} already exists. Pass --force to replace it.`,
      );
    }
  }
  if (options.copy && !ctx.dryRun) await assertSiblingSplice(project.dir);
  await rewriteManifests(ctx, project.dir, sdk);
  if (localnetRow !== null && nextLocalnetSha !== undefined) {
    await rewriteLocalnetPin(ctx, project.dir, localnetRow.sha, nextLocalnetSha);
  }
  await rewriteSpliceVersion(ctx, project.dir, published.version);
  /** Proto pin. Reported so a person can decide whether it should move too. */
  const runtime = project.fileEnv.get('DAML_RUNTIME_VERSION');
  if (runtime !== undefined) ctx.io.note(`DAML_RUNTIME_VERSION stays ${runtime}\n`);
  if (options.copy) {
    /** Copy status. The sibling was checked above, before the manifests were written. */
    const copied = await copyFromSplice(ctx, project.dir);
    if (copied !== 0) return copied;
  }
  if (options.tag) {
    /** Tag status. A dirty tree is refused so the tag is not attached to the previous pins. */
    const tagged = await tagSplice(ctx, project.dir, published.version, tagExists);
    if (tagged !== 0) return tagged;
  }
  return 0;
}

/** Version and migration id from a network's `/info` document. */
type Published = {
  /** `synchronizer.current.version`. */
  version: string;
  /** `sv.migration_id` printed as text, or `unknown` when the field is absent. */
  migration: string;
};

/**
 * Fetch the network info document and read the current synchronizer version.
 * Throws when the request fails or the version is not a string. The old `synchronizer.active` shape throws too.
 */
async function publishedVersion(ctx: CommandContext, network: string): Promise<Published> {
  /** Info URL. `dev`, `test`, and `main` are the networks the endpoint publishes. */
  const url = `https://docs.${network}.global.canton.network.sync.global/info`;
  const response = await (ctx.fetch ?? fetch)(url);
  if (!response.ok) throw new Error(`Could not read the Splice version for '${network}'.`);
  const body = (await response.json()) as {
    synchronizer?: { current?: { version?: unknown } };
    sv?: { migration_id?: unknown };
  };
  const version = body.synchronizer?.current?.version;
  if (typeof version !== 'string' || version.length === 0) {
    throw new Error(`Could not read the Splice version for '${network}'.`);
  }
  const migration = body.sv?.migration_id;
  return {
    version,
    migration: migration === undefined || migration === null ? 'unknown' : String(migration),
  };
}

/**
 * Read `sdk-version` from the Splice release line's `daml.yaml`.
 * Throws when the file cannot be fetched or has no such line.
 */
async function publishedSdk(ctx: CommandContext, version: string): Promise<string> {
  /** Raw manifest for that release line. `canton-network/splice` is the repository `links.csv` uses. */
  const url = `https://raw.githubusercontent.com/canton-network/splice/refs/heads/release-line-${version}/daml.yaml`;
  const response = await (ctx.fetch ?? fetch)(url);
  if (!response.ok) throw new Error(`Could not read the SDK version for Splice ${version}.`);
  const sdk = readSdkLine(await response.text());
  if (sdk === undefined || sdk.length === 0) {
    throw new Error(`Could not read the SDK version for Splice ${version}.`);
  }
  return sdk;
}

/**
 * A `daml.yaml` under `daml/` and the SDK pin read from it.
 * `current` is undefined when the file has no `sdk-version` line.
 */
type ManifestPin = {
  /** Absolute path of the manifest. */
  file: string;
  /** Original text, including its newline style, so a rewrite can preserve it. */
  text: string;
  /** Value of `sdk-version`, or undefined when that key is absent. */
  current: string | undefined;
};

/**
 * Read each `daml.yaml` under `projectDir/daml` without changing it.
 * Directories named `.daml` or `node_modules` are skipped. A missing `daml/` returns an empty list.
 */
async function readManifestPins(projectDir: string): Promise<ManifestPin[]> {
  /** Manifests in walk order. */
  const files = await damlYamlFiles(join(projectDir, 'daml'));
  /** Pins in that same order, so a later rewrite stays stable. */
  const pins: ManifestPin[] = [];
  for (const file of files) {
    /** Current text, including its line ending style. */
    const text = await readFile(file, 'utf8');
    pins.push({ file, text, current: readSdkLine(text) });
  }
  return pins;
}

/**
 * Ask whether to write `sdk` into each `daml.yaml` whose pin differs.
 * An empty answer and `n` return false. End of input returns false as well, instead of
 * throwing `EndOfInputError`, so a closed stdin leaves the pins unchanged and the command
 * can still exit 0.
 */
async function askToUpdateSdk(ctx: CommandContext, sdk: string): Promise<boolean> {
  try {
    return await askYesNo(ctx.io, `Change sdk-version to ${sdk} in daml.yaml`, false);
  } catch (error) {
    /** Closed stdin takes the default answer, which is no. Any other failure still propagates. */
    if (error instanceof EndOfInputError) return false;
    throw error;
  }
}

/**
 * Rewrite `sdk-version` in each `daml.yaml` under `daml/` whose pin differs from `sdk`.
 * Prints each current and new version first, and warns when `sdk` is older than a current pin.
 * Then asks, defaulting to no. An empty answer, `n`, or end of input leaves every manifest unchanged
 * and prints a note. A manifest that already matches is not written, so its comments stay, even when
 * another manifest is updated. When every pin already matches, this prints nothing and does not ask.
 * Directories named `.daml` or `node_modules` are not walked.
 * `--dry-run` prints the same lines, does not read an answer, and writes nothing.
 */
async function rewriteManifests(
  ctx: CommandContext,
  projectDir: string,
  sdk: string,
): Promise<void> {
  const manifests = await readManifestPins(projectDir);
  /** Manifests whose pin is not already `sdk`. Matching files stay out of the preview and the write. */
  const outdated = manifests.filter((manifest) => manifest.current !== sdk);
  if (outdated.length === 0) return;
  for (const { file, current } of outdated) {
    ctx.io.note(`${file}: sdk-version ${current ?? '(none)'} -> ${sdk}\n`);
  }
  if (outdated.some(({ current }) => current !== undefined && compareVersions(sdk, current) < 0)) {
    ctx.io.note(`${warn(`! SDK ${sdk} is older than a current pin. The Daml build may fail.`)}\n`);
  }
  if (ctx.dryRun) {
    ctx.io.note('Would ask before changing sdk-version.\n');
    return;
  }
  const update = await askToUpdateSdk(ctx, sdk);
  if (!update) {
    ctx.io.note('Left sdk-version unchanged.\n');
    return;
  }
  for (const { file, text } of outdated) {
    await writeFile(file, rewriteSdkVersion(text, sdk));
  }
  ctx.io.note(`Changed sdk-version to ${sdk}.\n`);
}

/**
 * Resolve the commit SHA for Splice release tag `version` in `repo` via `git ls-remote`.
 * Prefers the dereferenced `^{}` commit object when `version` is an annotated tag.
 * Throws when `repo` is unsafe, `git ls-remote` fails, or the tag is not found.
 */
async function publishedSpliceCommit(
  ctx: CommandContext,
  projectDir: string,
  repo: string,
  version: string,
): Promise<string> {
  if (repo.startsWith('-')) {
    throw new Error(`Vendor repo '${repo}' must not be a git option.`);
  }
  const tagRef = `refs/tags/${version}`;
  /** Dereferenced tag ref, returned alongside `tagRef` for annotated tags. */
  const peeledRef = `${tagRef}^{}`;
  /** Remote ref lookup. Runs even under `--dry-run` because `capture` is read-only. */
  const result = await ctx.runner.capture(['git', 'ls-remote', '--tags', repo, tagRef, peeledRef], {
    cwd: projectDir,
    env: definedEnv(ctx.env),
  });
  if (result.code !== 0) {
    throw new Error(`Could not resolve Splice tag '${version}' from ${repo}.`);
  }
  let sha: string | undefined;
  for (const raw of result.stdout.split(/\r?\n/)) {
    /** Two tab-separated fields: `<oid>\t<ref>`. */
    const [oid, ref] = raw.trim().split(/\s+/);
    if (!oid || !ref) continue;
    if (ref === peeledRef) {
      sha = oid;
      break;
    }
    if (ref === tagRef) sha = oid;
  }
  if (sha === undefined) {
    throw new Error(`Could not find Splice tag '${version}' in ${repo}.`);
  }
  assertSha(sha);
  return sha;
}

/**
 * Update the `localnet` commit SHA in `links.csv`, keeping comments and other rows unchanged.
 * Writes to a sibling temporary file and atomically renames it over `links.csv` so an
 * interrupted write never leaves a truncated pin file. `--dry-run` prints the change only.
 */
async function rewriteLocalnetPin(
  ctx: CommandContext,
  projectDir: string,
  currentSha: string,
  nextSha: string,
): Promise<void> {
  const path = join(projectDir, 'links.csv');
  const text = await readFile(path, 'utf8');
  const updated = rewriteLinksSha(text, 'localnet', nextSha);
  ctx.io.note(`links.csv: localnet ${currentSha} -> ${nextSha}\n`);
  if (!ctx.dryRun) {
    /** Temporary file on the same filesystem so `rename` replaces `links.csv` atomically. */
    const temp = join(projectDir, `.links.csv.${randomUUID()}.tmp`);
    try {
      await writeFile(temp, updated);
      await rename(temp, path);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
  }
}

/**
 * Set `SPLICE_VERSION` in `.env`, keeping every other line.
 * `--dry-run` prints the change and does not write.
 */
async function rewriteSpliceVersion(
  ctx: CommandContext,
  projectDir: string,
  version: string,
): Promise<void> {
  /** Path of the project env file. It is a project marker, so it exists. */
  const path = join(projectDir, '.env');
  const text = await readFile(path, 'utf8');
  ctx.io.note(`.env: SPLICE_VERSION -> ${version}\n`);
  if (!ctx.dryRun) {
    await writeFile(path, rewriteEnvAssignment(text, 'SPLICE_VERSION', version));
  }
}

/** Sibling Splice checkout, two directories above `quickstart/`. The path `sync-network.sh` used. */
function siblingSpliceDir(projectDir: string): string {
  return join(projectDir, '..', '..', 'splice');
}

/**
 * Throw when the sibling Splice checkout cannot supply a copy.
 * Requires the checkout and its `daml/dars` directory.
 * Called before `versions sync` writes, so a missing path does not leave a half-updated tree.
 */
async function assertSiblingSplice(projectDir: string): Promise<void> {
  const sibling = siblingSpliceDir(projectDir);
  const required = [sibling, join(sibling, 'daml', 'dars')];
  for (const path of required) {
    try {
      await access(path);
    } catch {
      throw new Error(`No sibling Splice checkout at ${sibling}. Missing ${path}.`);
    }
  }
}

/**
 * True when `refs/tags/splice-<version>` already resolves.
 * A non-zero exit from `git rev-parse` means the tag is not there. The caller decides whether that is an error.
 */
async function tagExistsAt(
  ctx: CommandContext,
  projectDir: string,
  version: string,
): Promise<boolean> {
  const existing = await ctx.runner.capture(
    ['git', 'rev-parse', '--verify', '--quiet', `refs/tags/${spliceTag(version)}`],
    { cwd: projectDir, env: definedEnv(ctx.env) },
  );
  return existing.code === 0;
}

/**
 * True when git reports any staged, unstaged, or untracked change.
 * Throws when `git status` itself fails, because a tag must not be guessed.
 */
async function workingTreeDirty(ctx: CommandContext, projectDir: string): Promise<boolean> {
  const result = await ctx.runner.capture(['git', 'status', '--porcelain'], {
    cwd: projectDir,
    env: definedEnv(ctx.env),
  });
  if (result.code !== 0) throw new Error('Could not read git status before tagging.');
  return result.stdout.trim().length > 0;
}

/**
 * Create `splice-<version>` on the current commit when the working tree is clean.
 * `exists` was decided before the rewrite. A dirty tree throws with the tag command to run
 * after committing, and does not create the tag. `--dry-run` prints the tag and does not run git.
 */
async function tagSplice(
  ctx: CommandContext,
  projectDir: string,
  version: string,
  exists: boolean,
): Promise<number> {
  const tag = spliceTag(version);
  if (ctx.dryRun) {
    ctx.io.note(`Would tag ${tag}\n`);
    return 0;
  }
  if (await workingTreeDirty(ctx, projectDir)) {
    /** Delete line, included only when `--force` is about to replace a tag that is already there. */
    const drop = exists ? `git tag -d ${tag}\n` : '';
    throw new Error(
      `Commit the version update before tagging ${tag}. Then run:\n${drop}git tag ${tag} -m "${spliceTagMessage(version)}"`,
    );
  }
  if (exists) {
    const removed = await loggedRun(ctx.io, ctx.runner, ['git', 'tag', '-d', tag], {
      cwd: projectDir,
      env: definedEnv(ctx.env),
    });
    if (removed !== 0) return removed;
  }
  return loggedRun(ctx.io, ctx.runner, ['git', 'tag', tag, '-m', spliceTagMessage(version)], {
    cwd: projectDir,
    env: definedEnv(ctx.env),
  });
}

/**
 * Copy DARs that already exist in `daml/dars` from the sibling checkout.
 * `assertSiblingSplice` has already required those paths. `--dry-run` prints them and copies nothing.
 */
async function copyFromSplice(ctx: CommandContext, projectDir: string): Promise<number> {
  const sibling = siblingSpliceDir(projectDir);
  const dars = join(sibling, 'daml', 'dars');
  if (ctx.dryRun) {
    ctx.io.note(`Would copy DARs from ${dars}\n`);
    return 0;
  }
  await copyExistingDars(dars, join(projectDir, 'daml', 'dars'));
  ctx.io.note('Updated vendored DARs.\n');
  return 0;
}

/**
 * Copy `.dar` files from `source` over the same names in `dest`.
 * A DAR that is not already in `dest` is skipped, matching `rsync --existing`. `daml.yaml` is not a DAR.
 */
async function copyExistingDars(source: string, dest: string): Promise<void> {
  const names = await readdir(source);
  for (const name of names) {
    if (!name.endsWith('.dar')) continue;
    const target = join(dest, name);
    try {
      await access(target);
    } catch {
      continue;
    }
    await cp(join(source, name), target);
  }
}

/**
 * Paths of `daml.yaml` files under `dir`.
 * `.daml` and `node_modules` are not entered. A missing `dir` returns an empty list.
 */
async function damlYamlFiles(dir: string): Promise<string[]> {
  const found: string[] = [];
  async function walk(current: string): Promise<void> {
    let entries: Dirent[];
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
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
 * Register `qs versions sync`.
 * The network defaults to `dev`. `--dry-run` fetches and writes nothing.
 */
export function registerVersions(program: Command, deps: CommandDeps): void {
  const versions = deps
    .addSharedOptions(program.command('versions'))
    .description('Update the Splice pin, and the SDK pin when confirmed');
  deps
    .addSharedOptions(versions.command('sync'))
    .description('Set SPLICE_VERSION from a Canton Network and ask before changing sdk-version')
    .argument('[network]', 'Network name: dev, test, or main', 'dev')
    .option('--tag', 'Tag splice-<version> when the working tree is clean after the update')
    .option('--force', 'Replace an existing splice-<version> tag')
    .option('--copy', 'Update vendored DARs from a sibling splice checkout')
    .action(async (network: string, _local: unknown, command: Command) => {
      const opts = command.opts<{ tag?: boolean; force?: boolean; copy?: boolean }>();
      await deps.run(command, (ctx) =>
        runVersionsSync(ctx, {
          network,
          tag: opts.tag === true,
          force: opts.force === true,
          copy: opts.copy === true,
        }),
      );
    });
}
