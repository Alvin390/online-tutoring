import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

/**
 * 015Fixes / 02 — a blocked student's receipt refused because the M-Pesa
 * message was already used: the box keeps what they pasted, so they can see
 * it and paste the right one. (The words come from the server through the
 * page's error toast, as for every refused receipt.)
 */

vi.mock('@shared/config/FlagsContext', () => ({ useFlag: () => true, useFlagsLoaded: () => true }));
vi.mock('@features/payments/hooks/useMpesaAvailable', () => ({ useMpesaAvailable: () => false, useMpesaOffer: () => ({ available: false, demo: false }) }));

describe('blocked screen, receipt refused', () => {
  it('keeps the pasted message in the box', async () => {
    const { default: BlockedStudentScreen } = await import('@features/registration/components/BlockedStudentScreen');
    const onSubmitReceipt = vi.fn().mockResolvedValue({ success: false, error: { code: 'mpesa_used' } });
    const student = { studentName: 'Amina', blocked: true, blockReason: 'Unpaid fees', feeBalance: 2000, receiptStatus: 'approved' };
    render(<MemoryRouter><BlockedStudentScreen session="morning" studentData={student} phoneNumber="+254711000009" onSubmitReceipt={onSubmitReceipt} onBack={vi.fn()} /></MemoryRouter>);
    const box = screen.getByPlaceholderText(/Paste Entire M-PESA receipt/);
    fireEvent.change(box, { target: { value: 'UKF1A2B3C4 Confirmed. Ksh2,000.00 sent' } });
    await act(async () => { fireEvent.submit(box.closest('form')); });
    expect(onSubmitReceipt).toHaveBeenCalledWith('UKF1A2B3C4 Confirmed. Ksh2,000.00 sent');
    expect(box.value).toBe('UKF1A2B3C4 Confirmed. Ksh2,000.00 sent');
    expect(box.disabled).toBe(false);
  });
});
