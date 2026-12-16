// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

const PACKAGE = '#quickstart-licensing:Licensing';
export const OFFER_TEMPLATE = `${PACKAGE}.LicenseOffer:LicenseOffer`;
export const LICENSE_TEMPLATE = `${PACKAGE}.License:License`;

/** A contract that a party's node does not hold, with the data the node needs to use it. */
export interface Disclosure {
  templateId: string;
  contractId: string;
  createdEventBlob: string;
  synchronizerId: string;
}

export interface InstrumentId {
  admin: string;
  id: string;
}

export interface LicenseParams {
  meta: { values: Record<string, string> };
}

/** The arguments of a `LicenseOffer` contract, in the JSON form of the Ledger API. */
export interface OfferTerms {
  provider: string;
  params: LicenseParams;
  fee: string;
  feeInstrumentId: InstrumentId;
  licenseDuration: { microseconds: string };
  allocationFactory: string;
  settlementFactory: string;
}

/** The content of `offer.json`, which the provider publishes next to the page. */
export interface PublishedOffer {
  /** Base URL of the token registry of `terms.feeInstrumentId`. */
  registryUrl: string;
  terms: OfferTerms;
  disclosure: Disclosure;
}
