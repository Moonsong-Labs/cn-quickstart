// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { AxiosError, type AxiosResponse } from 'axios';
import { expect, test } from 'vitest';
import { type PendingCommand, submitWithRetryId } from '../src/utils/retryCommandId';

/** Builds the error axios throws for this status, or for a lost connection when it is undefined. */
function failure(status?: number) {
  const response = status === undefined ? undefined : ({ status } as AxiosResponse);
  return new AxiosError('failed', undefined, undefined, undefined, response);
}

/** A page with a list of payment requests. `submit` fails with `error` when it is set. */
function page() {
  const pending = new Map<string, PendingCommand>();
  const commandIds: string[] = [];
  return {
    list: ['old'],
    refreshes: 0,
    commandIds,
    submit(error?: Error) {
      return submitWithRetryId({
        pending,
        key: 'license',
        listed: this.list,
        submit: async (commandId) => {
          commandIds.push(commandId);
          if (error) throw error;
        },
        refreshUntilShown: async (isShown) => {
          this.refreshes++;
          return isShown(this.list);
        },
      });
    },
  };
}

test.each([
  ['a lost connection', failure()],
  ['a 502', failure(502)],
  ['a 504', failure(504)],
])('a retry after %s sends the same command ID', async (_label, error) => {
  const view = page();
  await expect(view.submit(error)).rejects.toBe(error);
  await view.submit();
  expect(view.commandIds[1]).toBe(view.commandIds[0]);
});

test.each([
  ['a bad request', failure(400)],
  ['a server error', failure(500)],
  ['a failure before sending', new Error('no client')],
])('%s fails at once, and the next command has a new ID', async (_label, error) => {
  const view = page();
  await expect(view.submit(error)).rejects.toBe(error);
  expect(view.refreshes).toBe(0);
  await view.submit();
  expect(view.commandIds[1]).not.toBe(view.commandIds[0]);
});

test('a lost answer counts as success when the list shows the item', async () => {
  const view = page();
  const submitted = view.submit(failure());
  view.list = ['old', 'new'];
  await expect(submitted).resolves.toBeUndefined();
});

test('a rejected retry keeps its command ID until the list shows the item', async () => {
  const view = page();
  const duplicate = failure(500);
  await expect(view.submit(failure())).rejects.toThrow();
  await expect(view.submit(duplicate)).rejects.toBe(duplicate);
  const third = view.submit(duplicate);
  view.list = ['old', 'new'];
  await expect(third).resolves.toBeUndefined();
  expect(new Set(view.commandIds).size).toBe(1);
});

test('after the list shows the item of a lost answer, the next command creates another one', async () => {
  const view = page();
  await expect(view.submit(failure())).rejects.toThrow();
  view.list = ['old', 'new'];
  await view.submit();
  expect(view.commandIds[1]).not.toBe(view.commandIds[0]);
});
