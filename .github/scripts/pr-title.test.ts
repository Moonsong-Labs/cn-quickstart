// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { checkTitle } from './pr-title.ts';

/** Standard Conventional Commits types. The checker must accept each one. */
const STANDARD_TYPES = [
  'feat',
  'fix',
  'docs',
  'style',
  'refactor',
  'perf',
  'test',
  'build',
  'ci',
  'chore',
  'revert',
] as const;

/** The workflow that runs this checker. */
const WORKFLOW = readFileSync(
  join(import.meta.dirname, '..', 'workflows', 'pr-description.yml'),
  'utf8',
);

/** The aggregate workflow. The title check must stay out of `ci-ok`. */
const CI = readFileSync(join(import.meta.dirname, '..', 'workflows', 'ci.yml'), 'utf8');

describe('checkTitle', () => {
  test('accepts every standard type, a scope, and a breaking-change mark', () => {
    for (const type of STANDARD_TYPES) {
      assert.equal(checkTitle(`${type}: subject`), undefined);
      assert.equal(checkTitle(`${type}(auth): subject`), undefined);
      assert.equal(checkTitle(`${type}!: subject`), undefined);
      assert.equal(checkTitle(`${type}(deps-dev)!: subject`), undefined);
    }
  });

  test('accepts the examples it tells the author to use', () => {
    const message = checkTitle('not a conventional title');
    assert.ok(message !== undefined);
    /** Titles copied out of the failure text. Each one has to pass. */
    const examples = message
      .split('\n')
      .filter((line) => line.startsWith('Example: '))
      .map((line) => line.slice('Example: '.length));
    assert.deepEqual(examples, [
      'ci: 👷 Install dpm with a plain bootstrap',
      'feat(auth): ✨ Add OIDC tenants',
    ]);
    for (const example of examples) assert.equal(checkTitle(example), undefined);
  });

  test('accepts a subject with no gitmoji', () => {
    assert.equal(checkTitle('feat: add UUID for contract keys uniqueness'), undefined);
    assert.equal(checkTitle('test: wait for PQS to catch up before ledger tests'), undefined);
    assert.equal(
      checkTitle('build(deps): bump follow-redirects in /quickstart/frontend'),
      undefined,
    );
    assert.equal(checkTitle('ci: x'), undefined);
    assert.equal(checkTitle('fix(ui/form): correct the label'), undefined);
    assert.equal(checkTitle('perf(api.v2): faster reads'), undefined);
  });

  test('names the format when the title is not a Conventional Commit', () => {
    /** Titles that must fail, including a newline that could inject a command. */
    const rejected = [
      '',
      'Install dpm',
      'Feat: Add tenants',
      'feature: add tenants',
      'CI: verify downloads',
      'ci:',
      'ci: ',
      'ci:   ',
      'ci:subject',
      'ci:  subject',
      ' feat: subject',
      'feat(): add',
      'feat!(auth): add',
      'feat(auth) : add',
      'feat (auth): add',
      'feat(auth)!:',
      'feat(auth)!: ',
      'feat(has space): add',
      'ci: ok\n::error::injected',
    ];
    for (const title of rejected) {
      const message = checkTitle(title);
      assert.ok(message !== undefined, `accepted ${JSON.stringify(title)}`);
      assert.ok(message.includes('type(optional-scope)!: subject'));
      assert.ok(message.includes('feat(auth): ✨ Add OIDC tenants'));
      assert.ok(message.includes('gitmoji may start the subject and is not required'));
    }
  });
});

describe('pr-description workflow', () => {
  test('reruns on an edited title and passes it through the environment', () => {
    assert.match(WORKFLOW, /types:\s*\[opened, edited, reopened, synchronize, ready_for_review\]/);
    assert.match(WORKFLOW, /PR_TITLE:\s*\$\{\{\s*github\.event\.pull_request\.title\s*\}\}/);
    assert.doesNotMatch(WORKFLOW, /^\s*paths:/m);
    assert.ok(WORKFLOW.includes('name: PR description'));
    /** `run` lines. The title must not be interpolated into one of them. */
    const runLines = WORKFLOW.split('\n').filter((line) => /^\s*run:/.test(line));
    assert.ok(runLines.length > 0);
    for (const line of runLines) {
      assert.ok(!line.includes('github.event.pull_request.title'), line);
    }
  });

  test('reports the title when the description check has failed', () => {
    // GitHub treats an if with no status function as success(), which would
    // skip the title step after a description failure.
    assert.match(
      WORKFLOW,
      /if:\s*\$\{\{\s*!cancelled\(\)\s*&&\s*steps\.tests\.outcome == 'success'\s*\}\}/,
    );
  });

  test('leaves ci-ok aggregating the other jobs only', () => {
    /** The `needs` list of the `ci-ok` job, brackets included. */
    const needs = / {2}ci-ok:[\s\S]*?\n {4}needs:\s*\[([\s\S]*?)\]/.exec(CI);
    assert.ok(needs !== null);
    assert.doesNotMatch(needs[1], /pr-description|pr-title/);
    assert.ok(needs[1].includes('integration-test'));
  });
});
