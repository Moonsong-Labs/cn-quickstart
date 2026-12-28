// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import type { Runner } from '../src/lib/exec.ts';
import { ensureLocalnet } from '../src/lib/localnet.ts';
import { readProject } from '../src/lib/project.ts';
import { scriptedIo } from './io.ts';
import {
  localnetCache,
  projectCleaner,
  TEST_SPLICE_VERSION,
  tempProject,
} from './project-fixture.ts';

const cleaner = projectCleaner();

afterEach(() => cleaner.cleanup());

/** Runner whose `run` calls `run`. The fetch uses no other method. */
function runnerWith(run: (cmd: string[]) => Promise<number>): Runner {
  return {
    run,
    capture: () => Promise.resolve({ code: 0, stdout: '', stderr: '' }),
    lines: () => (async function* empty() {})(),
    background: () => Promise.resolve({ stop() {} }),
  };
}

/**
 * Fetch the LocalNet cache of the checkout at `dir` with `runner`.
 * Returns the status and the notes that the fetch printed.
 */
async function fetchWith(dir: string, runner: Runner, dryRun = false) {
  const io = scriptedIo([]);
  const status = await ensureLocalnet({ io: io.io, env: {}, dryRun, runner }, readProject(dir, {}));
  return { status, noted: io.noted() };
}

/**
 * Runner that records each command and plants a LocalNet folder at the checkout step.
 * `fails` picks the command that returns 1.
 */
function checkoutRunner(fails: (cmd: string[]) => boolean = () => false) {
  /** Temporary checkout, taken from `git init` so the runner can plant the source there. */
  let tmp = '';
  const calls: string[][] = [];
  const runner = runnerWith(async (cmd) => {
    calls.push(cmd);
    if (cmd[1] === 'init') tmp = cmd.at(-1) ?? '';
    if (cmd.includes('checkout')) {
      const source = join(tmp, 'cluster/compose/localnet');
      await mkdir(source, { recursive: true });
      await writeFile(join(source, 'compose.yaml'), 'services: {}\n');
    }
    return fails(cmd) ? 1 : 0;
  });
  return { runner, calls, tmp: () => tmp };
}

/** Temporary checkouts that a fetch left beside the cache folder. */
async function leftovers(dir: string): Promise<string[]> {
  const names = await readdir(dirname(localnetCache(dir)));
  return names.filter((name) => name.startsWith('.qs-fetch-'));
}

/** Writes `files` as LocalNet override patches of the checkout at `dir`. */
async function writePatches(dir: string, files: Record<string, string>): Promise<string> {
  const patchesDir = join(dir, 'docker', 'modules', 'localnet-overrides', 'patches');
  await mkdir(patchesDir, { recursive: true });
  for (const [name, text] of Object.entries(files)) await writeFile(join(patchesDir, name), text);
  return patchesDir;
}

describe('ensureLocalnet', () => {
  test('dry-run prints the tag and the cache folder, and does not fetch', async () => {
    const dir = await tempProject(cleaner.dirs);
    await rm(localnetCache(dir), { recursive: true, force: true });
    const calls: string[][] = [];
    const { status, noted } = await fetchWith(
      dir,
      runnerWith(async (cmd) => {
        calls.push(cmd);
        return 0;
      }),
      true,
    );
    expect(status).toBe(0);
    expect(calls).toEqual([]);
    expect(noted).toContain(`at ${TEST_SPLICE_VERSION} to ${localnetCache(dir)}`);
  });

  test('a failed fetch removes the temporary checkout', async () => {
    const dir = await tempProject(cleaner.dirs);
    await rm(localnetCache(dir), { recursive: true, force: true });
    const fake = checkoutRunner((cmd) => cmd.includes('fetch'));
    expect((await fetchWith(dir, fake.runner)).status).toBe(1);
    expect(await leftovers(dir)).toEqual([]);
    expect(fake.calls.some((cmd) => cmd.includes('checkout'))).toBe(false);
  });

  test('fetches the tag, replaces the cache folder and applies the patches in order', async () => {
    const dir = await tempProject(cleaner.dirs);
    const dest = localnetCache(dir);
    await writeFile(join(dest, 'old.txt'), 'old');
    const patchesDir = await writePatches(dir, {
      'README.md': '# ignored\n',
      '02-second.patch': 'patch-2\n',
      '01-first.patch': 'patch-1\n',
    });
    const fake = checkoutRunner();
    expect((await fetchWith(dir, fake.runner)).status).toBe(0);
    expect(await readFile(join(dest, 'compose.yaml'), 'utf8')).toBe('services: {}\n');
    await expect(readFile(join(dest, 'old.txt'), 'utf8')).rejects.toThrow();
    expect(await leftovers(dir)).toEqual([]);
    const tmp = fake.tmp();
    expect(fake.calls).toContainEqual([
      'git',
      '-C',
      tmp,
      'fetch',
      '--depth',
      '1',
      '--filter=blob:none',
      'origin',
      `refs/tags/${TEST_SPLICE_VERSION}`,
    ]);
    /** Patch commands issued, in lexicographical patch filename order. */
    const applyCalls = fake.calls.filter((cmd) => cmd.includes('apply'));
    expect(applyCalls).toEqual([
      [
        'git',
        '-C',
        tmp,
        'apply',
        '--directory=cluster/compose/localnet',
        join(patchesDir, '01-first.patch'),
      ],
      [
        'git',
        '-C',
        tmp,
        'apply',
        '--directory=cluster/compose/localnet',
        join(patchesDir, '02-second.patch'),
      ],
    ]);
    const stamp = await readFile(`${dest}.patches`, 'utf8');
    expect(stamp).toContain('01-first.patch:');
    expect(stamp).toContain('02-second.patch:');
  });

  test('fails loudly and keeps the existing cache when a patch fails to apply', async () => {
    const dir = await tempProject(cleaner.dirs);
    const dest = localnetCache(dir);
    await writeFile(join(dest, 'keep.txt'), 'original');
    await writePatches(dir, { '01-broken.patch': 'bad patch\n' });
    const fake = checkoutRunner((cmd) => cmd.includes('apply'));
    await expect(fetchWith(dir, fake.runner)).rejects.toThrow(
      `Patch '01-broken.patch' failed to apply to localnet at ${TEST_SPLICE_VERSION}.`,
    );
    expect(await readFile(join(dest, 'keep.txt'), 'utf8')).toBe('original');
    expect(await leftovers(dir)).toEqual([]);
  });

  test('leaves the cache folder when the checkout has no LocalNet folder', async () => {
    const dir = await tempProject(cleaner.dirs);
    const dest = localnetCache(dir);
    await writeFile(join(dest, 'old.txt'), 'old');
    /** A patch makes the existing cache stale, so the fetch runs. */
    await writePatches(dir, { '01-first.patch': 'patch-1\n' });
    await expect(
      fetchWith(
        dir,
        runnerWith(() => Promise.resolve(0)),
      ),
    ).rejects.toThrow('Left');
    expect(await readFile(join(dest, 'old.txt'), 'utf8')).toBe('old');
  });
});
