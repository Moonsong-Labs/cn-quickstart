// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { describe, expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';

/** Prompt source, imported by the spawned entry the same way `main.ts` uses it. */
const promptsUrl = new URL('../src/lib/prompts.ts', import.meta.url).href;

/** Runner source. Its `run` gives the child the terminal, as every attached `qs` command does. */
const execUrl = new URL('../src/lib/exec.ts', import.meta.url).href;

describe('createStdioPrompt', () => {
  test('leaves stdin to a child when no question was asked', async () => {
    /**
     * Entry shaped like the end of `main.ts`. The child prints the first line it reads.
     * It waits first, so a reader that `createStdioPrompt` started at once has taken the line by then.
     */
    const entry = [
      `import { createStdioPrompt } from ${JSON.stringify(promptsUrl)};`,
      `import { realRunner } from ${JSON.stringify(execUrl)};`,
      'const io = createStdioPrompt();',
      'try {',
      "  const child = ['sh', '-c', 'sleep 0.3; IFS= read -r line; printf \"child:%s\" \"$line\"'];",
      '  process.exitCode = await realRunner().run(child, { cwd: process.cwd() });',
      '} finally {',
      '  io.close();',
      '}',
    ].join('\n');
    /** Runs `entry` with stdin on a pipe, so the parent and its child cannot both read the line. */
    const parent = spawn(process.execPath, ['--eval', entry], {
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    parent.stdin.end('hello\n');
    /** Stdout of `parent`, which is what its child printed. */
    let stdout = '';
    parent.stdout.setEncoding('utf8');
    parent.stdout.on('data', (text: string) => {
      stdout += text;
    });
    const [status] = await once(parent, 'close');
    expect(status).toBe(0);
    expect(stdout).toBe('child:hello');
  });

  test.each(['stdout', 'stderr'] as const)(
    'a %s error other than EPIPE still stops the process',
    (stream) => {
      /** Entry that hits `stream` with EIO after `createStdioPrompt` adds its error listeners. */
      const entry = [
        `import { createStdioPrompt } from ${JSON.stringify(promptsUrl)};`,
        'createStdioPrompt();',
        `process.${stream}.destroy(Object.assign(new Error('write EIO'), { code: 'EIO' }));`,
      ].join('\n');
      const { status, stderr } = spawnSync(process.execPath, ['--eval', entry], {
        encoding: 'utf8',
      });
      expect(stderr).toContain('write EIO');
      expect(status).toBe(1);
    },
  );
});
