// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import * as sdk from '@canton-network/dapp-sdk';
import { useEffect, useState } from 'react';

/** Finds the installed wallets and restores the last session. The SDK expects one call per page. */
const restored = sdk.init();

/** The party that the user selected in a connected CIP-0103 wallet. */
export function useWalletParty() {
  const [party, setParty] = useState<string>();

  useEffect(() => {
    const onAccountsChanged = (accounts: sdk.AccountsChangedEvent) =>
      setParty(primaryParty(accounts));
    const onStatusChanged = ({ connection }: sdk.StatusEvent) => {
      if (!connection.isConnected) setParty(undefined);
    };
    const restore = async () => {
      await restored;
      await sdk.onAccountsChanged(onAccountsChanged);
      await sdk.onStatusChanged(onStatusChanged);
      if ((await sdk.isConnected()).isConnected) setParty(primaryParty(await sdk.listAccounts()));
    };
    restore().catch(() => setParty(undefined));
    return () => {
      void sdk.removeOnAccountsChanged(onAccountsChanged);
      void sdk.removeOnStatusChanged(onStatusChanged);
    };
  }, []);

  return {
    party,
    async connect() {
      const { isConnected, reason } = await sdk.connect();
      if (!isConnected) throw new Error(reason ?? 'The wallet did not connect.');
      const selected = primaryParty(await sdk.listAccounts());
      if (!selected)
        throw new Error('Your wallet has no party. Add one there, then connect again.');
      setParty(selected);
    },
    async disconnect() {
      await sdk.disconnect();
      setParty(undefined);
    },
  };
}

function primaryParty(accounts: sdk.ListAccountsResult): string | undefined {
  return accounts.find((account) => account.primary)?.partyId;
}
