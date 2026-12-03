import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';

/**
 * 015Fixes / 03 — the teacher's edit to an M-Pesa message another student
 * already used: the edit form stays open with who holds it and
 * "Use it anyway", which saves again allowing it.
 */

beforeEach(() => { vi.resetModules(); });
afterEach(() => { cleanup(); });

const HELD = 'This M-Pesa message is already used by Amani Wanjiru, Form 3, Evening.';
const student = { id: '+254700000470', studentName: 'Baraka Otieno', class: 'Form 3', subjects: 'English', receiptMessage: 'UKE5F6G7H8 Confirmed.', feeBalance: 0, approvalStatus: 'approved' };

async function table(onEdit) {
  vi.doMock('@shared/config/FlagsContext', () => ({ useFlag: () => false }));
  vi.doMock('@features/auth/context/AuthContext', () => ({ useAuthState: () => ({ tierRank: 3, isSuperadmin: false }) }));
  vi.doMock('@services/api/fees', () => ({ postLedgerEntry: vi.fn() }));
  const { default: StudentTable } = await import('@/features/dashboard/components/StudentTable.jsx');
  render(<StudentTable session="evening" students={[student]} loading={false} onDelete={vi.fn()} onEdit={onEdit}
    onView={vi.fn()} onExport={vi.fn()} onBlock={vi.fn()} onUnblock={vi.fn()} onApprove={vi.fn()} onDecline={vi.fn()}
    onBulkAction={vi.fn()} />);
}

describe('edit refused: the message is already used', () => {
  it('shows who holds it and "Use it anyway", which saves allowing it', async () => {
    const onEdit = vi.fn()
      .mockResolvedValueOnce({ success: false, mpesaUsed: HELD })
      .mockResolvedValueOnce({ success: true });
    await table(onEdit);
    fireEvent.click(screen.getByTitle('Edit student'));
    fireEvent.change(screen.getByPlaceholderText('Payment details or receipt message'), { target: { value: 'UKE1A2B3C4 Confirmed.' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm' })); });
    expect(onEdit).toHaveBeenLastCalledWith('evening', student.id, expect.objectContaining({ receiptMessage: 'UKE1A2B3C4 Confirmed.' }), student.id, { allowShared: false });
    expect(screen.getByRole('alert').textContent).toContain(HELD);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Use it anyway' })); });
    expect(onEdit).toHaveBeenLastCalledWith('evening', student.id, expect.objectContaining({ receiptMessage: 'UKE1A2B3C4 Confirmed.' }), student.id, { allowShared: true });
    expect(screen.queryByRole('button', { name: 'Use it anyway' })).toBeNull();
  });

  it('typing a different message clears the note', async () => {
    await table(vi.fn().mockResolvedValue({ success: false, mpesaUsed: HELD }));
    fireEvent.click(screen.getByTitle('Edit student'));
    const box = screen.getByPlaceholderText('Payment details or receipt message');
    fireEvent.change(box, { target: { value: 'UKE1A2B3C4 Confirmed.' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm' })); });
    expect(screen.getByRole('button', { name: 'Use it anyway' })).toBeTruthy();
    fireEvent.change(box, { target: { value: 'UKE9Z8Y7X6 Confirmed.' } });
    expect(screen.queryByRole('button', { name: 'Use it anyway' })).toBeNull();
  });
});
