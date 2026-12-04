// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { run, runIntegration } from './run';

const quickstart = resolve(import.meta.dir, '../..');
const repository = resolve(quickstart, '..');
const frontend = join(quickstart, 'frontend');
const playwright = join(quickstart, 'integration-test');
const assets = await mkdtemp(join(tmpdir(), 'quickstart-license-frontend-'));

try {
  // Build into a temporary directory so a development stack can keep serving its own assets.
  await run([process.execPath, 'run', 'gen:openapi'], { cwd: frontend });
  await run([process.execPath, 'x', '--no-install', 'vite', 'build', '--outDir', assets], {
    cwd: frontend,
  });

  await runIntegration(
    async (project, credentialsFile) => {
      const container = `${project}-frontend`;
      const bunVersion = (await readFile(join(repository, '.bun-version'), 'utf8')).trim();
      await run(
        [
          'docker',
          'run',
          '--detach',
          '--rm',
          '--init',
          '--name',
          container,
          '--network',
          `${project}-default`,
          '--publish',
          '127.0.0.1::8081',
          '--env-file',
          credentialsFile,
          '--mount',
          `type=bind,source=${repository},target=/workspace,readonly`,
          '--mount',
          `type=bind,source=${assets},target=/frontend-dist,readonly`,
          '--workdir',
          '/workspace/quickstart/backend-ts',
          `oven/bun:${bunVersion}-slim`,
          'bun',
          '--no-env-file',
          'integration/frontend-server.ts',
        ],
        { capture: true },
      );
      let cleanupStatus: number;
      try {
        const binding = (
          await run(['docker', 'port', container, '8081/tcp'], { capture: true })
        ).trim();
        if (!/^127\.0\.0\.1:\d+$/.test(binding))
          throw new Error('Missing loopback port for the browser test');
        const url = `http://${binding}`;
        await run(
          [
            'curl',
            '--fail',
            '--silent',
            '--show-error',
            '--retry',
            '15',
            '--retry-all-errors',
            '--retry-delay',
            '1',
            '--max-time',
            '5',
            `${url}/api/health`,
          ],
          { capture: true },
        );

        const tag = `m5-browser-${randomUUID()}`;
        await run([
          'docker',
          'exec',
          container,
          'bun',
          '--no-env-file',
          'integration/frontend-fixtures.ts',
          'request',
          tag,
        ]);
        await run(
          [
            process.execPath,
            'x',
            '--no-install',
            'playwright',
            'test',
            '--config',
            'playwright.license-management.config.ts',
            ...process.argv.slice(2),
          ],
          {
            cwd: playwright,
            env: {
              ...process.env,
              M5_APP_URL: url,
              M5_FIXTURE_CONTAINER: container,
              M5_REQUEST_TAG: tag,
            },
          },
        );
      } finally {
        // Clean up even if the LocalNet runner has just received an interrupt.
        const cleanup = Bun.spawn(['docker', 'rm', '-f', container], { stdout: 'ignore' });
        cleanupStatus = await cleanup.exited;
      }
      if (cleanupStatus !== 0) throw new Error('Could not remove the browser test container');
    },
    { stopExistingLocalNet: false, runLedgerTests: false },
  );
} finally {
  await rm(assets, { recursive: true, force: true });
}
