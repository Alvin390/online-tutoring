import { useState } from 'react';
import Modal from '@components/ui/Modal';

/**
 * 015Fixes / 04 — approving a receipt whose M-Pesa message another student
 * already used. The server refused it and said who holds it; the teacher can
 * approve anyway (siblings, one payment for two), which allows it.
 */
export default function SharedApprovalModal({ studentName, message, onApproveAnyway, onClose }) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      title={`Approve ${studentName}?`}
      onClose={busy ? () => {} : onClose}
      onConfirm={async () => {
        setBusy(true);
        try { await onApproveAnyway(); } finally { setBusy(false); }
      }}
      confirmLabel="Approve anyway"
      loading={busy}
      type="warning"
    >
      <p className="mb-2" data-testid="shared-approval-message">{message}</p>
      <p className="small text-muted mb-0">
        Approve anyway if one payment really covers both (for example, siblings). Otherwise, close this and ask
        {' '}{studentName} for the message of their own payment.
      </p>
    </Modal>
  );
}
