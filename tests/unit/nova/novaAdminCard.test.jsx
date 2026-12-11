import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

/** 021Fixes / 07 — Superadmin → Nova: today's share, 30 days, unanswered questions, the switch. */
const getNovaAdmin = vi.fn();
const setNovaEnabled = vi.fn();
vi.mock('@services/api/novaAdmin', () => ({ getNovaAdmin: (...a) => getNovaAdmin(...a), setNovaEnabled: (...a) => setNovaEnabled(...a) }));
const { default: NovaCard } = await import('../../../src/features/admin/components/NovaCard.jsx');

const VIEW = {
  enabled: true,
  today: { date: '2026-12-12', share: 1200, used: 40, left: 1160, resetsAt: '2026-12-13T00:00:00.000Z', aiDownSince: null },
  days: [{ date: '2026-12-12', questions: 5, aiAnswers: 4, writtenAnswers: 1, neurons: 40, up: 2, down: 1, mismatch: 0, cooldowns: 0 }],
  gaps: [{ sample: 'how do I print receipts', count: 3, tab: 'fees', reason: 'no_match', lastAt: 1765500000000 }],
};
beforeEach(() => {
  getNovaAdmin.mockReset().mockResolvedValue(VIEW);
  setNovaEnabled.mockReset().mockResolvedValue({ ok: true, enabled: false });
});

describe('the Nova card', () => {
  it('shows today, the days and the unanswered questions', async () => {
    render(<NovaCard />);
    expect(await screen.findByText('1,160')).toBeTruthy();
    expect(screen.getByText(/resets at 3:00 am/i)).toBeTruthy();
    expect(screen.getByText('how do I print receipts')).toBeTruthy();
    expect(screen.getByRole('cell', { name: '2 / 1' })).toBeTruthy();
  });
  it('the switch asks first, then turns Nova off', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<NovaCard />);
    const toggle = await screen.findByRole('switch', { name: /Nova for this school/ });
    fireEvent.click(toggle);
    await waitFor(() => expect(setNovaEnabled).toHaveBeenCalledWith(false));
    expect(await screen.findByText(/Nova is off for this school/)).toBeTruthy();
  });
  it('says when the AI has been unreachable', async () => {
    getNovaAdmin.mockResolvedValue({ ...VIEW, today: { ...VIEW.today, aiDownSince: Date.now() - 2 * 3600e3 } });
    render(<NovaCard />);
    expect(await screen.findByText(/can't reach its AI/)).toBeTruthy();
  });
});
