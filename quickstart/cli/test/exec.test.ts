// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { dryRunRunner, formatCommand, realRunner } from '../src/lib/exec.ts';

/** Temp directories from this file. `afterEach` deletes them. */
const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** New temp directory that `afterEach` deletes. */
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'qs-exec-'));
  dirs.push(dir);
  return dir;
}

describe('formatCommand', () => {
  test('quotes arguments that the shell would split', () => {
    expect(formatCommand(['docker', 'compose', '-f', 'my file.yaml'])).toBe(
      "docker compose -f 'my file.yaml'",
    );
    expect(formatCommand(['echo', "a'b"])).toBe(`echo 'a'\\''b'`);
  });
});

describe('dryRunRunner', () => {
  test('does not spawn run, and still captures', async () => {
    /** Stand-in for the real runner. `run` would fail the test if dry-run called it. */
    let captured = false;
    const real = {
      run() {
        throw new Error('dry-run spawned a command');
      },
      capture() {
        captured = true;
        return Promise.resolve({ code: 0, stdout: 'ok', stderr: '' });
      },
    };
    /** Dry-run wrapper. `run` returns success without calling `real.run`. */
    const runner = dryRunRunner(real);
    expect(await runner.run(['docker'], { cwd: '/' })).toBe(0);
    expect(await runner.capture(['docker', 'version'], { cwd: '/' })).toEqual({
      code: 0,
      stdout: 'ok',
      stderr: '',
    });
    expect(captured).toBe(true);
    expect(realRunner).toBeTypeOf('function');
  });
});

describe('realRunner run', () => {
  test('returns 128 plus the signal number when a signal kills the child', async () => {
    expect(await realRunner().run(['sh', '-c', 'kill -TERM $$'], { cwd: '/' })).toBe(143);
  });
});

describe('realRunner background', () => {
  test('appends the child output after the text already in the file', async () => {
    const dir = await tempDir();
    const output = join(dir, 'out.log');
    await writeFile(output, 'earlier\n');
    const child = await realRunner().background(['sh', '-c', 'echo started'], {
      cwd: dir,
      output,
    });
    await vi.waitFor(async () => expect(await readFile(output, 'utf8')).toBe('earlier\nstarted\n'));
    child.stop();
  });

  test('rejects when the child cannot start', async () => {
    const dir = await tempDir();
    /** Not executable, so the spawn fails with EACCES, an error other than a missing tool. */
    const tool = join(dir, 'tool');
    await writeFile(tool, '#!/bin/sh\n', { mode: 0o644 });
    await expect(
      realRunner().background([tool], { cwd: dir, output: join(dir, 'out.log') }),
    ).rejects.toMatchObject({ code: 'EACCES' });
  });
});
