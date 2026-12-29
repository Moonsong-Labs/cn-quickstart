// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { randomUUID } from 'node:crypto';
import type { BrowserContext } from '@playwright/test';
import { type AppUser, readJson } from './appUser';

export const TEST_WALLET = 'Test wallet';

interface LedgerRequest {
  requestMethod: string;
  resource: string;
  query?: Record<string, string>;
  body?: unknown;
}

interface WalletMessage {
  target?: string;
  type?: string;
  request: { id?: string; method: string; params: unknown };
}

type Answer = { result: unknown } | { error: { code: number; message: string } };

/**
 * Adds a CIP-0103 wallet to each page of the context, in the way that a browser extension does.
 * The wallet approves each request, and the user's own node signs and submits it.
 */
export async function addTestWallet(context: BrowserContext, user: AppUser): Promise<void> {
  let isConnected = false;
  const connection = () => ({ isConnected, isNetworkConnected: isConnected });

  async function answer(method: string, params: unknown): Promise<unknown> {
    switch (method) {
      case 'connect':
        isConnected = true;
        return connection();
      case 'disconnect':
        isConnected = false;
        return null;
      case 'isConnected':
        return connection();
      case 'status':
        return {
          provider: { id: TEST_WALLET, providerType: 'browser' },
          connection: connection(),
        };
      case 'listAccounts':
        return [
          {
            primary: true,
            partyId: user.party,
            status: 'allocated',
            hint: '',
            publicKey: '',
            namespace: '',
            networkId: 'canton:localnet',
            signingProviderId: 'participant',
          },
        ];
      case 'ledgerApi':
        return callLedger(user, params as LedgerRequest);
      case 'prepareExecuteAndWait': {
        const commandId = randomUUID();
        const payload = await callLedger(user, {
          requestMethod: 'post',
          resource: '/v2/commands/submit-and-wait',
          body: { commandId, ...(params as object) },
        });
        return { tx: { status: 'executed', commandId, payload } };
      }
      default:
        throw new Error(`The test wallet does not support ${method}`);
    }
  }

  await context.exposeFunction(
    'answerAsTestWallet',
    async (method: string, params: unknown): Promise<Answer> => {
      try {
        return { result: await answer(method, params) };
      } catch (error) {
        return { error: { code: -32603, message: String(error) } };
      }
    },
  );

  await context.addInitScript((name) => {
    const target = 'test-wallet';
    const send = (message: object) => window.postMessage({ ...message, target }, '*');

    window.addEventListener('canton:requestProvider', () => {
      const detail = { id: target, name, target };
      window.dispatchEvent(new CustomEvent('canton:announceProvider', { detail }));
    });
    window.addEventListener('message', async ({ data }: MessageEvent<WalletMessage>) => {
      if (data?.target !== target) return;
      if (data.type === 'SPLICE_WALLET_EXT_READY') send({ type: 'SPLICE_WALLET_EXT_ACK' });
      if (data.type !== 'SPLICE_WALLET_REQUEST' || data.request.id === undefined) return;
      const { id, method, params } = data.request;
      const { answerAsTestWallet } = window as unknown as {
        answerAsTestWallet: (method: string, params: unknown) => Promise<Answer>;
      };
      const response = { jsonrpc: '2.0', id, ...(await answerAsTestWallet(method, params)) };
      send({ type: 'SPLICE_WALLET_RESPONSE', response });
    });
  }, TEST_WALLET);
}

async function callLedger(
  { ledgerUrl, token }: AppUser,
  { requestMethod, resource, query, body }: LedgerRequest,
): Promise<unknown> {
  const url = new URL(resource, ledgerUrl);
  for (const [name, value] of Object.entries(query ?? {})) url.searchParams.set(name, value);
  return readJson(
    await fetch(url, {
      method: requestMethod.toUpperCase(),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
}
