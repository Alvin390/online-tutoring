import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act, within } from '@testing-library/react';

/**
 * 015Fixes / 07 — the Shared before tab: read when chosen; each shared code
 * with its students; Keep at once; Refuse only for a registration, after
 * saying what it does.
 */

const api = vi.hoisted(() => ({
  listRefusedPayments: vi.fn(),
  acceptRefusedPayment: vi.fn(),
  dismissRefusedPayment: vi.fn(),
  listSharedBefore: vi.fn(),
  keepShared: vi.fn(),
  refuseShared: vi.fn(),
}));
vi.mock('@services/api/mpesa', () => api);

const CODES = [{
  key: 'UKB1A2B3C4', code: 'UKB1A2B3C4',
  students: [
    { session: 'evening', sessionName: 'Evening', phone: '+254700000002', name: 'Baraka Otieno', class: 'Form 3', registeredAt: Date.UTC(2026, 10, 4, 9), kinds: ['reg'], reviewed: null, canRefuse: true },
    { session: 'evening', sessionName: 'Evening', phone: '+254700000009', name: 'Imani Mutua', class: 'Form 3', registeredAt: Date.UTC(2026, 10, 1, 9), kinds: ['fee'], reviewed: null, canRefuse: false },
  ],
}];

let Panel;
beforeEach(async () => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.listRefusedPayments.mockResolvedValue({ refusals: [] });
  api.listSharedBefore.mockResolvedValue({ codes: CODES });
  ({ default: Panel } = await import('@/features/dashboard/components/mpesa/RefusedPaymentsPanel.jsx'));
});
afterEach(() => cleanup());

async function openShared() {
  render(<Panel />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show refused' })); });
  expect(api.listSharedBefore).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByRole('tab', { name: 'Shared before' })); });
  return screen.getAllByTestId('shared-student');
}

describe('Shared before', () => {
  it('lists each code with its students; Refuse only for a registration', async () => {
    const [baraka, imani] = await openShared();
    expect(api.listSharedBefore).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('shared-code').textContent).toContain('M-Pesa code UKB1A2B3C4, used by 2 students');
    expect(baraka.textContent).toContain('Baraka Otieno (Form 3, Evening) · registered 4 Nov 2026');
    expect(within(baraka).getByRole('button', { name: 'Refuse' })).toBeTruthy();
    expect(imani.textContent).toContain('fee receipt');
    expect(within(imani).queryByRole('button', { name: 'Refuse' })).toBeNull();
    expect(within(imani).getByRole('button', { name: 'Keep' })).toBeTruthy();
  });

  it('Keep: sent at once, the list read again', async () => {
    api.keepShared.mockResolvedValue({ ok: true });
    const [, imani] = await openShared();
    await act(async () => { fireEvent.click(within(imani).getByRole('button', { name: 'Keep' })); });
    expect(api.keepShared).toHaveBeenCalledWith('UKB1A2B3C4', 'evening', '+254700000009');
    expect(api.listSharedBefore).toHaveBeenCalledTimes(2);
  });

  it('Refuse: says what it does first; Cancel sends nothing; Yes refuses', async () => {
    api.refuseShared.mockResolvedValue({ ok: true });
    const [baraka] = await openShared();
    fireEvent.click(within(baraka).getByRole('button', { name: 'Refuse' }));
    expect(baraka.textContent).toContain('Send Baraka Otieno back to resubmit? They will be out of class until they paste the message for their own payment and you approve it.');
    fireEvent.click(within(baraka).getByRole('button', { name: 'Cancel' }));
    expect(api.refuseShared).not.toHaveBeenCalled();
    fireEvent.click(within(baraka).getByRole('button', { name: 'Refuse' }));
    await act(async () => { fireEvent.click(within(baraka).getByRole('button', { name: 'Yes, refuse' })); });
    expect(api.refuseShared).toHaveBeenCalledWith('UKB1A2B3C4', 'evening', '+254700000002');
  });
});
