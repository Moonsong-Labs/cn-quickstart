// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import { useState } from 'react';
import { Input, Label } from './Form';
import Modal from './Modal';

/** Asks to confirm an archive, with an optional reason. The caller mounts it only while it is open. */
export function ArchiveLicenseDialog({
  licenseNum,
  user,
  onClose,
  onArchive,
}: {
  licenseNum: number;
  /** The name of the license's user. Users can each have a license with the same number. */
  user: string;
  onClose: () => void;
  onArchive: (reason: string) => void;
}) {
  const [reason, setReason] = useState('');

  return (
    <Modal
      show
      title={`Archive license #${licenseNum}`}
      confirmVariant="danger"
      confirmButtonLabel="Archive"
      onClose={onClose}
      onConfirm={() => onArchive(reason.trim())}
    >
      <p className="break-words">
        This removes the license of <strong>{user}</strong> from the ledger. You cannot undo it.
      </p>
      <div className="mt-4 flex flex-col gap-1">
        <Label htmlFor="archive-reason">Reason (optional)</Label>
        <Input
          id="archive-reason"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </div>
    </Modal>
  );
}
