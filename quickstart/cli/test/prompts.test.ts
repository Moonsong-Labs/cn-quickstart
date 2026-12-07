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

  test('leaves stdin to a child after a question', async () => {
    /**
     * Entry that answers one question, then runs a child that prints the next line it reads.
     * The child waits first, so a reader that kept reading after the answer has taken the line by then.
     */
    const entry = [
      `import { createStdioPrompt } from ${JSON.stringify(promptsUrl)};`,
      `import { realRunner } from ${JSON.stringify(execUrl)};`,
      'const io = createStdioPrompt();',
      'try {',
      "  process.stdout.write('answer:' + (await io.readLine()) + '\\n');",
      "  const child = ['sh', '-c', 'sleep 0.3; IFS= read -r line; printf \"child:%s\" \"$line\"'];",
      '  process.exitCode = await realRunner().run(child, { cwd: process.cwd() });',
      '} finally {',
      '  io.close();',
      '}',
    ].join('\n');
    /** Runs `entry` with stdin on a pipe. The second line goes in after the answer comes out. */
    const parent = spawn(process.execPath, ['--eval', entry], {
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    parent.stdin.write('first\n');
    /** Stdout of `parent`: its answer, then what its child printed. */
    let stdout = '';
    parent.stdout.setEncoding('utf8');
    parent.stdout.on('data', (text: string) => {
      stdout += text;
      if (stdout === 'answer:first\n') parent.stdin.end('second\n');
    });
    const [status] = await once(parent, 'close');
    expect(status).toBe(0);
    expect(stdout).toBe('answer:first\nchild:second');
  });

  test('Ctrl-C after a question on a terminal reaches the child', async () => {
    /**
     * Entry that answers one question, then runs a child that exits 7 on SIGINT.
     * The terminal sends SIGINT for Ctrl-C only while the reader keeps it out of raw mode.
     */
    const entry = [
      `import { createStdioPrompt } from ${JSON.stringify(promptsUrl)};`,
      `import { realRunner } from ${JSON.stringify(execUrl)};`,
      'const io = createStdioPrompt();',
      'try {',
      "  io.write('? ');",
      '  await io.readLine();',
      "  const child = ['sh', '-c', 'trap \"printf child:INT; exit 7\" INT; printf child:ready; while :; do sleep 0.05; done'];",
      '  process.exitCode = await realRunner().run(child, { cwd: process.cwd() });',
      '} finally {',
      '  io.close();',
      '}',
    ].join('\n');
    /** Everything the terminal showed, echoed input included. */
    let screen = '';
    /** Runs `entry` on a pseudo-terminal. It answers the question, then presses Ctrl-C. */
    const parent = Bun.spawn([process.execPath, '--eval', entry], {
      terminal: {
        data(terminal, data) {
          screen += new TextDecoder().decode(data);
          if (screen.endsWith('? ')) terminal.write('yes\n');
          if (screen.endsWith('child:ready')) terminal.write('\x03');
        },
      },
    });
    /** Kills `parent` if the child never sees SIGINT, so the test fails instead of hanging. */
    const timer = setTimeout(() => parent.kill('SIGKILL'), 3000);
    const status = await parent.exited;
    clearTimeout(timer);
    parent.terminal?.close();
    expect(screen).toContain('child:INT');
    expect(status).toBe(7);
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
