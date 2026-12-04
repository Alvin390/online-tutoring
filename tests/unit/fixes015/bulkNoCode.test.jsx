import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, cleanup, act, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '@/context/ToastContext';
import StudentSearchPanel from '@features/dashboard/components/StudentSearchPanel.jsx';

/**
 * 015Fixes / 04 — the bulk "Approve receipts" confirmation flags, by name,
 * the receipts with no M-Pesa code (with the one-use switch on). A flag only:
 * they are approved like the rest. (Harness from 003Fixes / 06.)
 */

const api = vi.hoisted(() => ({
  BulkInterrupted: class extends Error {},
  DEFAULT_LIMITS: { block: 25, blockFees: 8, unblock: 25, approveReceipts: 8 },
  runBulk: vi.fn(),
  undoBulk: vi.fn(),
  listBulkActions: vi.fn(),
}));
vi.mock('@services/api/students', () => api);
vi.mock('@shared/config/FlagsContext', () => ({ useFlag: (k) => k === 'fees.enabled' || k === 'payments.oneUsePerMpesa' }));
vi.mock('@features/auth/context/AuthContext', () => ({ useAuthState: () => ({ tierRank: 3, isSuperadmin: false }) }));

beforeEach(async () => {
  sessionStorage.clear();
  api.runBulk.mockReset();
  (await import('@features/dashboard/bulk/recentBulk')).__resetRecentBulk();
});
afterEach(() => cleanup());

const at = (ms) => ({ toMillis: () => ms, toDate: () => new Date(ms) });
const kid = (n, name, over = {}) => ({
  id: `+2547110${String(n).padStart(5, '0')}`, studentName: name, parentPhone: `+2547110${String(n).padStart(5, '0')}`,
  class: 'Form 3', subjects: 'English', receiptMessage: 'OLD Confirmed', receiptStatus: 'expired',
  approvalStatus: 'approved', blocked: true, feeBalance: 0, registeredAt: at(Date.parse('2026-10-01T09:00:00Z') - n * 60_000), ...over,
});
const roster = [
  kid(1, 'Amina Owes', { feeBalance: 1500, pendingReceipt: 'QAB123XYZ9 Confirmed', receiptStatus: 'pending' }),
  kid(2, 'Brian Owes', { feeBalance: 1500, pendingReceipt: 'QAB124XYZ9 Confirmed', receiptStatus: 'pending' }),
  kid(3, 'Chebet Cash', { pendingReceipt: 'I paid cash to the teacher', receiptStatus: 'pending' }),
  kid(4, 'Dan NoReceipt'),
];

function renderPanel() {
  const noop = vi.fn();
  return render(
    <ToastProvider>
      <MemoryRouter>
        <StudentSearchPanel
          session="morning" sessionDoc={{ id: 'morning', name: 'Morning', classes: ['Form 3'] }} students={roster} loading={false}
          onDelete={noop} onEdit={noop} onExport={noop} onBlock={noop} onUnblock={noop} onApprove={noop} onDecline={noop}
        />
      </MemoryRouter>
    </ToastProvider>
  );
}

const statusChip = (label) => within(screen.getByRole('group', { name: 'Filter by status' })).getByRole('button', { name: new RegExp(`^${label}\\b`) });

describe('Approve receipts: the no-code flag', () => {
  it('names the receipt with no M-Pesa code, and still approves all three', async () => {
    api.runBulk.mockResolvedValue({ batchId: 'A1', done: 3, skipped: {}, failed: [], undoUntilMs: Date.now() + 1_800_000, total: 3 });
    renderPanel();
    fireEvent.click(statusChip('Receipt to review'));
    await waitFor(() => expect(screen.getAllByRole('checkbox', { name: /^Select (?!all )/ })).toHaveLength(3));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all students on this page' }));
    const bar = await screen.findByRole('region', { name: 'Selected students' });
    fireEvent.click(within(bar).getByRole('button', { name: 'Approve receipts' }));

    expect(await screen.findByText('Approve 3 students?')).toBeTruthy();
    expect(screen.getByTestId('bulk-no-code').textContent).toBe('No M-Pesa code found in this message: Chebet Cash.');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Approve 3 students' })); });
    expect(api.runBulk.mock.calls[0][0].items).toHaveLength(3);
  });
});
