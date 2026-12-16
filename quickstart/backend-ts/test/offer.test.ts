// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { describe, expect, test, vi } from 'vitest';
import { createApp } from '../src/app.ts';
import type { Database } from '../src/offer.ts';

const registryUrl = 'http://registry.example';

function getOffer(rows: unknown[]) {
  const pqs = { query: async () => ({ rows }) } as unknown as Database;
  return createApp(pqs, registryUrl).handle(new Request('http://localhost/offer'));
}

describe('GET /offer', () => {
  test('returns the disclosure in the form that the Ledger API accepts', async () => {
    const payload = { provider: 'provider::1', fee: '100.0000000000' };
    const response = await getOffer([
      {
        contract_id: '00ab',
        package_id: 'f00d',
        payload,
        metadata: Buffer.from([0xfb, 0xff, 0xfe]),
      },
    ]);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      registryUrl,
      terms: payload,
      disclosure: {
        templateId: 'f00d:Licensing.LicenseOffer:LicenseOffer',
        contractId: '00ab',
        createdEventBlob: '+//+',
      },
    });
  });

  test('reports that the provider has no offer', async () => {
    expect((await getOffer([])).status).toBe(404);
  });

  test('fails when PQS did not store the disclosure', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const row = { contract_id: '00ab', package_id: 'f00d', payload: {}, metadata: null };

    expect((await getOffer([row])).status).toBe(500);
    expect(String(log.mock.calls[0]?.[0])).toContain('PQS_PIPELINE_FILTER_METADATA');
    log.mockRestore();
  });
});
