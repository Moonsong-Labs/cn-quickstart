// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

// Runs `qs` on the process terminal. Importers use `cli.ts`, so this file needs no
// `import.meta.main` check, which is never true for a `.ts` entry before Node.js 24.3.
import { createStdioPrompt } from './lib/prompts.ts';
import { bad } from './lib/style.ts';

/**
 * True when Node.js could not resolve an npm package, as on a fresh clone before `pnpm install`.
 * A missing relative module is a broken checkout, not a missing install, so it returns false.
 */
function isMissingPackage(error: unknown): boolean {
  if (
    !(error instanceof Error) ||
    (error as NodeJS.ErrnoException).code !== 'ERR_MODULE_NOT_FOUND'
  ) {
    return false;
  }
  return error.message.startsWith('Cannot find package');
}

/** CLI module. Loaded dynamically so a missing install prints the fix instead of a stack trace. */
let cli: typeof import('./cli.ts');
try {
  cli = await import('./cli.ts');
} catch (error) {
  if (!isMissingPackage(error)) throw error;
  process.stderr.write(
    `${bad('qs cannot start: its dependencies are not installed.')}\n` +
      'Run pnpm install in the repository root, then run the command again.\n',
  );
  process.exit(1);
}

/** Real terminal. Closed in `finally` so a prompt error still releases stdin. */
const io = createStdioPrompt();
try {
  process.exitCode = await cli.runCli(process.argv.slice(2), io);
} finally {
  io.close();
}
