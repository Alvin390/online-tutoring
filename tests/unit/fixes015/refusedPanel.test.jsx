import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act, within } from '@testing-library/react';

/**
 * 015Fixes / 05 — the Refused payments panel: read when opened; each row says
 * who was refused and who used the message first; Accept and Dismiss take the
 * row away; a refusal to accept is shown in words and the row stays.
 */

const api = vi.hoisted(() => ({
  listRefusedPayments: vi.fn(),
  acceptRefusedPayment: vi.fn(),
  dismissRefusedPayment: vi.fn(),
}));
vi.mock('@services/api/mpesa', () => api);

const ROWS = [
  { id: 'reg_evening_+254700000002_UKR1', kind: 'reg', action: 'register', session: 'evening', sessionName: 'Evening', phone: '+254700000002',
    name: 'Baraka Otieno', class: 'Form 3', code: 'UKR1A2B3C4', message: 'UKR1A2B3C4 Confirmed.', heldBy: 'Amani Wanjiru, Form 3, Evening',
    heldBySelf: false, canAccept: true, tries: 2 },
  { id: 'fee_morning_+254700000004_UKR1', kind: 'fee', action: 'fee', session: 'morning', sessionName: 'Morning', phone: '+254700000004',
    name: 'Daudi Kamau', class: 'Grade 8', code: 'UKR1A2B3C4', message: 'UKR1A2B3C4 Confirmed.', heldBy: 'Daudi Kamau, Grade 8, Morning',
    heldBySelf: true, canAccept: true, tries: 1 },
];

let Panel; let refusalLine;
beforeEach(async () => {
  for (const fn of Object.values(api)) fn.mockReset();
  ({ default: Panel, refusalLine } = await import('@/features/dashboard/components/mpesa/RefusedPaymentsPanel.jsx'));
});
afterEach(() => cleanup());

const openPanel = async () => {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show refused' })); });
  return screen.getAllByTestId('refused-row');
};

describe('Refused payments panel', () => {
  it('reads nothing until opened, then lists the rows in words', async () => {
    api.listRefusedPayments.mockResolvedValue({ refusals: ROWS });
    render(<Panel />);
    expect(api.listRefusedPayments).not.toHaveBeenCalled();
    const rows = await openPanel();
    expect(api.listRefusedPayments).toHaveBeenCalledTimes(1);
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('Baraka Otieno (Form 3, Evening) registered with an M-Pesa message already used by Amani Wanjiru, Form 3, Evening.');
    expect(rows[0].textContent).toContain('tried 2 times');
    expect(refusalLine(ROWS[1])).toBe('Daudi Kamau (Grade 8, Morning) sent a fee receipt with an M-Pesa message already used by the same number.');
  });

  it('Accept puts it through and says where it went', async () => {
    api.listRefusedPayments.mockResolvedValue({ refusals: ROWS });
    api.acceptRefusedPayment.mockResolvedValue({ ok: true, action: 'register' });
    render(<Panel />);
    const [first] = await openPanel();
    await act(async () => { fireEvent.click(within(first).getByRole('button', { name: 'Accept' })); });
    expect(api.acceptRefusedPayment).toHaveBeenCalledWith(ROWS[0].id);
    expect(screen.getByRole('status').textContent).toBe('Accepted. Baraka Otieno is now waiting in Approvals.');
    expect(screen.getAllByTestId('refused-row')).toHaveLength(1);
  });

  it('approvals off: an accepted registration is registered', async () => {
    api.listRefusedPayments.mockResolvedValue({ refusals: [ROWS[0]] });
    api.acceptRefusedPayment.mockResolvedValue({ ok: true });
    render(<Panel approvals={false} />);
    const [first] = await openPanel();
    await act(async () => { fireEvent.click(within(first).getByRole('button', { name: 'Accept' })); });
    expect(screen.getByRole('status').textContent).toBe('Accepted. Baraka Otieno is registered.');
  });

  it('Dismiss takes the row away', async () => {
    api.listRefusedPayments.mockResolvedValue({ refusals: ROWS });
    api.dismissRefusedPayment.mockResolvedValue({ ok: true });
    render(<Panel />);
    const rows = await openPanel();
    await act(async () => { fireEvent.click(within(rows[1]).getByRole('button', { name: 'Dismiss' })); });
    expect(api.dismissRefusedPayment).toHaveBeenCalledWith(ROWS[1].id);
    expect(screen.getAllByTestId('refused-row')).toHaveLength(1);
  });

  it('a refusal to accept is shown in words; the row stays', async () => {
    api.listRefusedPayments.mockResolvedValue({ refusals: [ROWS[0]] });
    api.acceptRefusedPayment.mockRejectedValue(Object.assign(new Error('Baraka Otieno has registered since, with another message. Nothing to accept: dismiss this.'), { code: 'cannot_accept' }));
    render(<Panel />);
    const [first] = await openPanel();
    await act(async () => { fireEvent.click(within(first).getByRole('button', { name: 'Accept' })); });
    expect(screen.getByRole('alert').textContent).toBe('Baraka Otieno has registered since, with another message. Nothing to accept: dismiss this.');
    expect(screen.getAllByTestId('refused-row')).toHaveLength(1);
  });
});
