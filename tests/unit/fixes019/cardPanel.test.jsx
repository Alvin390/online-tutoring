import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

/** 019Fixes — the billing page's card, Change card, and the warning before it runs out. */
const visa = { brand: 'visa', last4: '4081', expMonth: 8, expYear: 2030 };
const master = { brand: 'mastercard', last4: '5559', expMonth: 3, expYear: 2031 };
let refreshCard; let cardPage; let showError; let tab;

beforeEach(() => {
  vi.resetModules(); sessionStorage.clear();
  refreshCard = vi.fn().mockResolvedValue({ card: visa, canChangeCard: true });
  cardPage = vi.fn().mockResolvedValue({ url: 'https://paystack.com/manage/subscriptions/x?subscription_token=t' });
  showError = vi.fn();
  tab = { opener: 'us', location: { replace: vi.fn() }, close: vi.fn() };
  vi.spyOn(window, 'open').mockImplementation(() => tab);
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

const mocks = (value) => {
  for (const p of ['@features/billing/context/BillingContext', '@/features/billing/context/BillingContext']) vi.doMock(p, () => ({ useBilling: () => value }));
  vi.doMock('@services/api/billing', () => ({ refreshCard, cardPage, initializeCheckout: vi.fn(), scheduleDowngrade: vi.fn(), cancelSubscription: vi.fn(), resumeSubscription: vi.fn(), cancelDowngrade: vi.fn(), getSchoolPayments: vi.fn() }));
  vi.doMock('@/context/ToastContext', () => ({ useToast: () => ({ showSuccess: vi.fn(), showError }), useOptionalToast: () => null }));
  vi.doMock('@shared/config/FlagsContext', () => ({ useFlag: () => false }));
  vi.doMock('@features/auth/context/AuthContext', () => ({ useAuthState: () => ({ tierRank: 2, isSuperadmin: false }) }));
};
const billing = (sub = {}, over = {}) => ({
  billingEnabled: true, inGrace: false, graceEndsAt: null, endsAt: Date.now() + 2e9, countdownFrom: null, isLocked: false, isExpired: false,
  subscription: { tier: 'silver', status: 'active', renewalMode: 'auto', renews: true, currentPeriodEnd: Date.now() + 2e9, canChangeCard: true, card: visa, ...sub },
  status: 'active', tier: 'silver', loading: false, refresh: vi.fn(), plan: null, ...over,
});

async function page(sub) {
  mocks(billing(sub));
  const { default: BillingPage } = await import('@/pages/BillingPage.jsx');
  await import('@/features/billing/card/CardPanel');
  render(<MemoryRouter><BillingPage /></MemoryRouter>);
  await act(async () => {});
}

describe('on the billing page', () => {
  it('shows the card and asks Paystack for it once', async () => {
    await page();
    const panel = await screen.findByTestId('your-card');
    expect(panel.textContent).toContain('Visa ending 4081');
    expect(panel.textContent).toContain('08/30');
    await waitFor(() => expect(refreshCard).toHaveBeenCalledTimes(1));
  });

  it('nothing for a school that does not pay by card', async () => {
    await page({ canChangeCard: false, card: null, renewalMode: 'manual' });
    expect(screen.queryByTestId('your-card')).toBeNull();
    expect(refreshCard).not.toHaveBeenCalled();
  });

  it('Change card opens Paystack\'s page in a tab that cannot reach back into this one', async () => {
    await page();
    fireEvent.click(await screen.findByRole('button', { name: 'Change card' }));
    expect(window.open).toHaveBeenCalledWith('', '_blank'); // at the press, so it is not blocked as a pop-up
    await waitFor(() => expect(tab.location.replace).toHaveBeenCalledWith('https://paystack.com/manage/subscriptions/x?subscription_token=t'));
    expect(tab.opener).toBeNull();
  });

  it('back from Paystack, the new card is there without a reload', async () => {
    await page();
    fireEvent.click(await screen.findByRole('button', { name: 'Change card' }));
    await waitFor(() => expect(tab.location.replace).toHaveBeenCalled());
    refreshCard.mockResolvedValue({ card: master, canChangeCard: true });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect(screen.getByTestId('your-card').textContent).toContain('Mastercard ending 5559'));
  });

  it('if the page can\'t be opened: says so, and closes the empty tab', async () => {
    cardPage.mockRejectedValue(new Error('Paystack could not open the card page.'));
    await page();
    fireEvent.click(await screen.findByRole('button', { name: 'Change card' }));
    await waitFor(() => expect(showError).toHaveBeenCalledWith('Paystack could not open the card page.'));
    expect(tab.close).toHaveBeenCalled();
  });

  it('a failed look-up is quiet: the card we know stays', async () => {
    refreshCard.mockRejectedValue(new Error('x'));
    await page();
    expect((await screen.findByTestId('your-card')).textContent).toContain('Visa ending 4081');
    expect(showError).not.toHaveBeenCalled();
  });
});

describe('the warning on the dashboard', () => {
  async function dashboard(card, over) {
    vi.useFakeTimers({ now: Date.parse('2030-08-10T09:00:00Z'), shouldAdvanceTime: true });
    mocks(billing({ card }, over));
    const { default: BillingGuard } = await import('@/features/billing/components/BillingGuard');
    await import('@/features/billing/card/CardExpiryNotice');
    render(<MemoryRouter initialEntries={['/dashboard']}><Routes><Route path="*" element={<BillingGuard><p>classes</p></BillingGuard>} /></Routes></MemoryRouter>);
    await act(async () => {});
  }
  const notice = () => screen.queryByTestId('card-expiry');

  it('in its last month: which card, when, and where to change it', async () => {
    await dashboard(visa);
    expect((await screen.findByTestId('card-expiry', {}, { timeout: 4000 })).textContent).toMatch(/Visa ending 4081 expires at the end of August/);
    expect(screen.getByRole('link', { name: 'Change card' }).getAttribute('href')).toBe('/billing');
  });
  it('expired', async () => {
    await dashboard({ ...visa, expMonth: 7 });
    expect((await screen.findByTestId('card-expiry', {}, { timeout: 4000 })).textContent).toMatch(/Visa ending 4081 has expired/);
  });
  it('not before its last month, and not without a card', async () => {
    await dashboard({ ...visa, expMonth: 9 });
    expect(notice()).toBeNull();
    cleanup(); vi.useRealTimers(); vi.resetModules();
    await dashboard(null);
    expect(notice()).toBeNull();
  });
  it('stands aside while the red renewal alert is on', async () => {
    await dashboard(visa, { countdownFrom: Date.parse('2030-08-10T00:00:00Z'), endsAt: Date.parse('2030-08-12T00:00:00Z') });
    expect(notice()).toBeNull();
  });
  it('can be dismissed', async () => {
    await dashboard(visa);
    fireEvent.click(await screen.findByRole('button', { name: /Dismiss/ }, { timeout: 4000 }));
    expect(notice()).toBeNull();
  });
});
