// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Page } from '../components/Page';
import ToastNotification from '../components/ToastNotification';
import { ToastProvider } from '../stores/toastStore';
import { OfferPage } from './OfferPage';
import type { PublishedOffer } from './offer';
import '../index.css';

function App() {
  const [offer, setOffer] = useState<PublishedOffer>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    loadOffer().then(setOffer, () => setFailed(true));
  }, []);

  if (offer) return <OfferPage offer={offer} />;
  return (
    <Page
      title="License"
      subtitle={failed ? 'The provider has not published an offer here.' : 'Loading the offer…'}
    />
  );
}

async function loadOffer(): Promise<PublishedOffer> {
  const response = await fetch(new URL('offer.json', document.baseURI), { cache: 'no-cache' });
  if (!response.ok) throw new Error(`offer.json returned HTTP ${response.status}`);
  return response.json();
}

const root = document.getElementById('root');
if (!root) {
  throw new Error('Root element #root was not found');
}

createRoot(root).render(
  <StrictMode>
    <ToastProvider>
      <App />
      <ToastNotification />
    </ToastProvider>
  </StrictMode>,
);
