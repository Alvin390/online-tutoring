import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, renderHook, screen, cleanup, fireEvent, act } from '@testing-library/react';

/**
 * 015Fixes / 04 — approval, the final check, on the dashboard:
 *   - every approval goes through the server under the switch (also with
 *     fees off, where it used to be a direct write), with "Approve anyway";
 *   - a refusal comes back with who holds the code (no error toast);
 *   - "No M-Pesa code found in this message" is flagged, only with the switch on;
 *   - the bulk skip words.
 */

const flags = {};
beforeEach(() => {
  vi.resetModules();
  for (const k of Object.keys(flags)) delete flags[k];
  vi.doMock('@shared/config/FlagsContext', () => ({ useFlag: (k) => flags[k] === true, useFlagsLoaded: () => true }));
});
afterEach(() => { cleanup(); });

const HELD = 'This M-Pesa message is already used by Amani Wanjiru, Form 3, Evening.';
const refusal = Object.assign(new Error(HELD), { name: 'ApiError', code: 'mpesa_used', status: 409 });

async function dashboardHook({ approveReceiptWithPayment }) {
  const direct = vi.fn();
  const toast = { showSuccess: vi.fn(), showError: vi.fn() };
  vi.doMock('@services/api/fees', () => ({ approveReceiptWithPayment }));
  vi.doMock('@features/sessions/hooks/useSessions', () => ({ useSessions: () => ({ sessions: [], loading: false }) }));
  vi.doMock('@services/firebase/firestore', () => ({
    subscribeToStudents: () => () => {}, subscribeToPendingApprovals: () => () => {},
    subscribeToClassLink: () => () => {}, getZoomLinks: async () => ({}),
    blockStudent: vi.fn(), unblockStudent: vi.fn(), approveReceipt: direct, declineReceipt: vi.fn(),
  }));
  vi.doMock('@/context/ToastContext', () => ({ useToast: () => toast, useOptionalToast: () => null }));
  const { useDashboard } = await import('@/features/dashboard/hooks/useDashboard.js');
  const { result } = renderHook(() => useDashboard());
  return { result, direct, toast };
}

describe('useDashboard.approveReceipt under the switch', () => {
  it('fees off: through the server (not the direct write), with "Approve anyway"', async () => {
    flags['payments.oneUsePerMpesa'] = true;
    const approveReceiptWithPayment = vi.fn().mockResolvedValue({ ok: true, posted: false });
    const { result, direct } = await dashboardHook({ approveReceiptWithPayment });
    await act(async () => { await result.current.approveReceipt('evening', '+254700000470', 'Baraka', { allowShared: true }); });
    expect(direct).not.toHaveBeenCalled();
    expect(approveReceiptWithPayment).toHaveBeenCalledWith({ session: 'evening', phone: '+254700000470', allowShared: true });
  });

  it('switch off, fees off: the direct write, as today', async () => {
    const approveReceiptWithPayment = vi.fn();
    const { result, direct } = await dashboardHook({ approveReceiptWithPayment });
    await act(async () => { await result.current.approveReceipt('evening', '+254700000470', 'Baraka'); });
    expect(direct).toHaveBeenCalledWith('evening', '+254700000470');
    expect(approveReceiptWithPayment).not.toHaveBeenCalled();
  });

  it('a refusal returns who holds it, with no error toast', async () => {
    flags['payments.oneUsePerMpesa'] = true;
    const { result, toast } = await dashboardHook({ approveReceiptWithPayment: vi.fn().mockRejectedValue(refusal) });
    let outcome;
    await act(async () => { outcome = await result.current.approveReceipt('evening', '+254700000470', 'Baraka'); });
    expect(outcome).toEqual({ success: false, mpesaUsed: HELD });
    expect(toast.showError).not.toHaveBeenCalled();
  });
});

describe('SharedApprovalModal', () => {
  it('says who holds it; "Approve anyway" approves', async () => {
    const { default: SharedApprovalModal } = await import('@/features/dashboard/components/SharedApprovalModal.jsx');
    const onApproveAnyway = vi.fn().mockResolvedValue(undefined);
    render(<SharedApprovalModal studentName="Baraka" message={HELD} onApproveAnyway={onApproveAnyway} onClose={vi.fn()} />);
    expect(screen.getByTestId('shared-approval-message').textContent).toBe(HELD);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Approve anyway' })); });
    expect(onApproveAnyway).toHaveBeenCalledTimes(1);
  });
});

describe('the no-code flag', () => {
  it('flags a message with no code, only with the switch on', async () => {
    const { default: NoCodeFlag } = await import('@/features/dashboard/components/NoCodeFlag.jsx');
    const { rerender } = render(<NoCodeFlag text="I paid cash on Monday" />);
    expect(screen.queryByTestId('no-mpesa-code')).toBeNull();
    flags['payments.oneUsePerMpesa'] = true;
    rerender(<NoCodeFlag text="I paid cash on Monday " />);
    expect(screen.getByTestId('no-mpesa-code').textContent).toBe('No M-Pesa code found in this message');
    rerender(<NoCodeFlag text="uke1a2b3c4 confirmed. Ksh1,500" />);
    expect(screen.queryByTestId('no-mpesa-code')).toBeNull();
  });

  it('on the payment prompt', async () => {
    flags['payments.oneUsePerMpesa'] = true;
    const { default: ApprovePaymentModal } = await import('@/features/dashboard/components/ApprovePaymentModal.jsx');
    render(<ApprovePaymentModal studentName="Baraka" sessionName="Evening" receipt="Paid cash to the teacher" owed={2000} onConfirm={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByTestId('no-mpesa-code')).toBeTruthy();
  });
});

describe('bulk skip words', () => {
  it('names the skip in words', async () => {
    const { describeSkipped } = await import('@/features/dashboard/bulk/bulkText.js');
    expect(describeSkipped({ mpesaUsed: 2 })).toEqual(['2 whose M-Pesa message is already used (approve them one by one to see who used it)']);
  });
});
