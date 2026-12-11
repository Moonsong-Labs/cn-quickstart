import { useState } from 'react';
import Modal from './Modal.tsx';
import { Input, Label } from './Form';
import type { License } from '../openapi';

type Props = {
  license: License;
  onClose: () => void;
  onArchive: (description: string) => void;
};

export default function LicenseArchiveModal({
  license,
  onClose,
  onArchive,
}: Props) {
  const [expireDescription, setExpireDescription] = useState('');

  return (
    <Modal
      show
      title="Archive License"
      onClose={onClose}
      onConfirm={() => {
        if (expireDescription.trim()) onArchive(expireDescription);
      }}
      size="lg"
      confirmVariant="danger"
      confirmButtonLabel="Archive"
    >
      <div className="flex flex-col gap-4">
        <div>
          <strong>License Contract ID:</strong> {license.contractId.substring(0, 24)}...
        </div>
        <div className="flex items-center gap-2">
          <Label htmlFor="expire-description">Description:</Label>
          <div className="min-w-0 flex-1">
            <Input
              id="expire-description"
              value={expireDescription}
              onChange={(e) => setExpireDescription(e.target.value)}
            />
          </div>
        </div>
      </div>
    </Modal>
  );
}
