// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { dryRunRunner, formatCommand, realRunner } from '../src/lib/exec.ts';

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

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

describe('realRunner capture', () => {
  test('returns the status and both streams of a failing child', async () => {
    const dir = await tempDir();
    expect(
      await realRunner().capture(['sh', '-c', 'echo out; echo err >&2; exit 3'], { cwd: dir }),
    ).toEqual({ code: 3, stdout: 'out\n', stderr: 'err\n' });
  });

  test('closes stdin, so a child that reads it does not wait', async () => {
    const dir = await tempDir();
    expect(await realRunner().capture(['cat'], { cwd: dir, timeoutMs: 2_000 })).toEqual({
      code: 0,
      stdout: '',
      stderr: '',
    });
  });

  test('rejects with ETIMEDOUT when the child exceeds timeoutMs', async () => {
    const dir = await tempDir();
    await expect(
      realRunner().capture(['sleep', '5'], { cwd: dir, timeoutMs: 200 }),
    ).rejects.toMatchObject({ code: 'ETIMEDOUT', message: 'sleep timed out after 0s' });
  });

  test('times out a child that ignores SIGTERM', async () => {
    const dir = await tempDir();
    const started = Date.now();
    await expect(
      realRunner().capture(['sh', '-c', "trap '' TERM; sleep 5"], { cwd: dir, timeoutMs: 200 }),
    ).rejects.toMatchObject({ code: 'ETIMEDOUT' });
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  test('maps a missing executable to status 127', async () => {
    const dir = await tempDir();
    expect((await realRunner().capture(['qs-missing-binary-xyz'], { cwd: dir })).code).toBe(127);
  });

  test('rejects when the child cannot start', async () => {
    const dir = await tempDir();
    /** Not executable, so the spawn fails with EACCES, an error other than a missing tool. */
    const tool = join(dir, 'tool');
    await writeFile(tool, '#!/bin/sh\n', { mode: 0o644 });
    await expect(realRunner().capture([tool], { cwd: dir })).rejects.toMatchObject({
      code: 'EACCES',
    });
  });
});

describe('realRunner run', () => {
  test('returns 128 plus the signal number when a signal kills the child', async () => {
    expect(await realRunner().run(['sh', '-c', 'kill -TERM $$'], { cwd: '/' })).toBe(143);
  });

  test('maps a missing executable to status 127', async () => {
    expect(await realRunner().run(['qs-missing-binary-xyz'], { cwd: '/' })).toBe(127);
  });
});

describe('realRunner lines', () => {
  test('ends the child and the iteration when the signal aborts', async () => {
    const ending = new AbortController();
    const seen: string[] = [];
    for await (const line of realRunner().lines(['sh', '-c', 'echo first; exec sleep 60'], {
      cwd: '/',
      signal: ending.signal,
    })) {
      seen.push(line);
      setTimeout(() => ending.abort(), 10);
    }
    expect(seen).toEqual(['first']);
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
    expect(await child.exited).toBe(0);
    expect(await readFile(output, 'utf8')).toBe('earlier\nstarted\n');
  });

  test('stop ends the child, and exited reports the signal', async () => {
    const dir = await tempDir();
    const child = await realRunner().background(['sleep', '60'], {
      cwd: dir,
      output: join(dir, 'out.log'),
    });
    child.stop();
    expect(await child.exited).toBe(143);
  });

  test('gives the child its own process group, so Ctrl-C does not reach it', async () => {
    const dir = await tempDir();
    const output = join(dir, 'out.log');
    const child = await realRunner().background(['sh', '-c', 'ps -o pgid= -p $$; echo $$'], {
      cwd: dir,
      output,
    });
    await child.exited;
    const [group, pid] = (await readFile(output, 'utf8')).trim().split(/\s+/);
    expect(group).toBe(pid);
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
