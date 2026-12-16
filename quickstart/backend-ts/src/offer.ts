// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import type { Pool } from 'pg';

export type Database = Pick<Pool, 'query'>;

const OFFER_TEMPLATE = 'quickstart-licensing:Licensing.LicenseOffer:LicenseOffer';

interface OfferRow {
  contract_id: string;
  package_id: string;
  payload: object;
  metadata: Buffer | null;
}

/**
 * Returns the newest active offer with the data that lets a user's node exercise it, or undefined
 * when there is none.
 */
export async function findCurrentOffer(pqs: Database) {
  const { rows } = await pqs.query<OfferRow>(
    `SELECT contract_id, creation_package_id AS package_id, payload, metadata
     FROM active($1) ORDER BY created_at_ix DESC LIMIT 1`,
    [OFFER_TEMPLATE],
  );
  const [offer] = rows;
  if (!offer) return undefined;
  if (!offer.metadata) {
    throw new Error('PQS did not store the offer disclosure. Set PQS_PIPELINE_FILTER_METADATA.');
  }
  return {
    terms: offer.payload,
    disclosure: {
      templateId: offer.package_id + OFFER_TEMPLATE.slice(OFFER_TEMPLATE.indexOf(':')),
      contractId: offer.contract_id,
      createdEventBlob: offer.metadata.toString('base64'),
    },
  };
}
