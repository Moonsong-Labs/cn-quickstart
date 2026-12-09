// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { run, runIntegration } from './run.ts';

const quickstart = resolve(import.meta.dirname, '../..');
const repository = resolve(quickstart, '..');
const frontend = join(quickstart, 'frontend');
const playwright = join(quickstart, 'integration-test');
const assets = await mkdtemp(join(tmpdir(), 'quickstart-license-frontend-'));

try {
  // Build into a temporary directory so a development stack can keep serving its own assets.
  await run(['pnpm', 'run', 'gen:openapi'], { cwd: frontend });
  await run(['pnpm', 'exec', 'vite', 'build', '--outDir', assets], {
    cwd: frontend,
  });

  await runIntegration(
    async (project, credentialsFile) => {
      const container = `${project}-frontend`;
      const nodeVersion = (await readFile(join(repository, '.nvmrc'), 'utf8')).trim();
      try {
        await run([
          'docker',
          'run',
          '--detach',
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
          `node:${nodeVersion}-slim`,
          'node',
          'integration/frontend-server.ts',
        ]);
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
          'node',
          'integration/frontend-fixtures.ts',
          'request',
          tag,
        ]);
        await run(
          [
            'pnpm',
            'exec',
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
        // run() refuses to start new commands after an interrupt.
        const existing = execFileSync('docker', ['ps', '-aq', '--filter', `name=^/${container}$`], {
          encoding: 'utf8',
        });
        if (existing.trim()) {
          execFileSync('docker', ['rm', '-f', container], {
            stdio: ['ignore', 'ignore', 'inherit'],
          });
        }
      }
    },
    { stopExistingLocalNet: false, runLedgerTests: false },
  );
} finally {
  await rm(assets, { recursive: true, force: true });
}
