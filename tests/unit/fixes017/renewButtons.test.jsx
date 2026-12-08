import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup, within, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';

/**
 * 017Fixes — the red alert says "Renew now", so the billing page has Renew,
 * Switch and Upgrade whenever it is on; they pay for the month after this one,
 * and the page says so before and after paying.
 */
const Where = () => <i data-testid="where">{useLocation().search}</i>;
const H = 3_600_000;
const D = 24 * H;
const REF = `sub_silver_${'a'.repeat(32)}`;
let checkout; let schedule; let payments; let path;

beforeEach(() => { vi.resetModules(); sessionStorage.clear(); path = '/billing'; });
afterEach(() => { cleanup(); vi.useRealTimers(); });

async function show({ endsIn = 30 * H, status = 'active', sub = {}, billing = {}, items = [] } = {}) {
  const end = Date.now() + endsIn;
  checkout = vi.fn(() => new Promise(() => {}));
  schedule = vi.fn().mockResolvedValue({ ok: true });
  payments = vi.fn().mockResolvedValue({ items, nextCursor: null });
  const value = {
    billingEnabled: true, inGrace: false, graceEndsAt: null, endsAt: end, countdownFrom: end - 48 * H, isLocked: status === 'locked',
    subscription: { tier: 'silver', status, renewalMode: 'manual', currentPeriodEnd: end, endsAt: end, ...sub },
    status, tier: 'silver', loading: false, refresh: vi.fn(), plan: null, ...billing,
  };
  for (const p of ['@features/billing/context/BillingContext', '@/features/billing/context/BillingContext']) vi.doMock(p, () => ({ useBilling: () => value }));
  vi.doMock('@services/api/billing', () => ({ initializeCheckout: checkout, scheduleDowngrade: schedule, cancelSubscription: vi.fn(), resumeSubscription: vi.fn(), cancelDowngrade: vi.fn(), getSchoolPayments: payments }));
  vi.doMock('@/context/ToastContext', () => ({ useToast: () => ({ showSuccess: vi.fn(), showError: vi.fn() }), useOptionalToast: () => null }));
  vi.doMock('@shared/config/FlagsContext', () => ({ useFlag: () => false }));
  vi.doMock('@features/auth/context/AuthContext', () => ({ useAuthState: () => ({ tierRank: 2, isSuperadmin: false }) }));
  const { default: BillingPage } = await import('@/pages/BillingPage.jsx');
  const { default: Banner } = await import('@/features/billing/components/GracePeriodCountdown');
  await import('@/features/billing/components/PaymentResult'); // its lazy chunk, loaded now
  render(<MemoryRouter initialEntries={[path]}><Banner /><BillingPage /><Where /></MemoryRouter>);
  return { end, value };
}
const alertOn = () => Boolean(screen.queryByRole('link', { name: 'Renew now' }));
const button = (name) => screen.queryByRole('button', { name });

describe('the buttons follow the red alert', () => {
  it.each([
    ['an M-Pesa month\'s last two days', {}, true],
    ['a trial\'s last two days', { status: 'trialing' }, true],
    ['before the alert', { endsIn: 10 * D }, false],
    ['a card that renews by itself', { sub: { renews: true, renewalMode: 'auto' }, billing: { countdownFrom: null, renews: true } }, false],
    ['a gifted school', { sub: { comp: true }, billing: { endsAt: null, countdownFrom: null } }, false],
    ['billing switched off', { billing: { billingEnabled: false } }, false],
  ])('%s', async (_name, opts, on) => {
    await show(opts);
    expect(alertOn()).toBe(on);
    expect(Boolean(button('Renew Silver'))).toBe(on);
    if (!on) expect(button('Your current plan').disabled).toBe(true);
  });

  it('they stay when the alert is dismissed', async () => {
    await show();
    fireEvent.click(button('Dismiss renewal reminder for this session'));
    expect(alertOn()).toBe(false);
    expect(button('Renew Silver').disabled).toBe(false);
  });

  it('they appear by themselves when the alert starts', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    await show({ endsIn: 50 * H });
    expect(button('Renew Silver')).toBeNull();
    await act(async () => { vi.advanceTimersByTime(2 * H + 200); });
    expect(button('Renew Silver')).not.toBeNull();
  });
});

describe('what they do', () => {
  it.each([['Renew Silver', 'silver'], ['Switch to Bronze', 'bronze'], ['Upgrade to Gold', 'gold']])('%s pays for it (a switch is not just scheduled)', async (name, tier) => {
    await show();
    fireEvent.click(button(/M-Pesa/));
    fireEvent.click(button(name));
    expect(checkout).toHaveBeenCalledWith(tier, 'mobile_money');
    expect(schedule).not.toHaveBeenCalled();
  });

  it('before the alert, "Switch" still only schedules', async () => {
    await show({ endsIn: 10 * D });
    fireEvent.click(button('Switch to Bronze'));
    expect(checkout).not.toHaveBeenCalled();
    expect(screen.getByText(/Move to Bronze at the end of this period/)).toBeTruthy();
  });

  it('says, before paying, when the new month starts; and when renewing opens if it isn\'t yet', async () => {
    const { longDay } = await import('@/features/billing/renewal');
    const { end } = await show();
    expect(screen.getByTestId('renew-early').textContent).toContain(longDay(end));
    cleanup(); vi.resetModules();
    const later = await show({ endsIn: 10 * D });
    expect(screen.queryByTestId('renew-early')).toBeNull();
    expect(screen.getByTestId('renew-note').textContent).toBe(`You can renew from ${longDay(later.value.countdownFrom)}.`);
  });

  it('a month paid ahead is shown with its dates', async () => {
    const start = Date.now() + D;
    await show({ endsIn: 31 * D, sub: { nextPeriodStart: start, nextTier: 'gold' } });
    const { longDay } = await import('@/features/billing/renewal');
    expect(screen.getByTestId('paid-ahead').textContent).toContain(`Gold, ${longDay(start)} to`);
    expect(within(document.body).getByTestId('renew-note').textContent).toMatch(/already paid for/);
  });
});

describe('back from Paystack', () => {
  const at = (ref) => { path = `/billing?ref=${ref}&trxref=x`; };

  it('paid early: both dates, and the address is cleaned', async () => {
    at(REF);
    const from = Date.now() + D; const to = from + 30 * D;
    const { value } = await show({ items: [{ id: `paystack_${REF}`, tier: 'silver', periodFrom: from, periodTo: to, createdAt: Date.now() }] });
    const { longDay } = await import('@/features/billing/renewal');
    const box = await screen.findByTestId('payment-received');
    expect(box.textContent).toContain(`carries on until ${longDay(from)}`);
    expect(box.textContent).toContain(`runs to ${longDay(to)}`);
    expect(value.refresh).toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe(''));
  });

  it('paid late: active now', async () => {
    at(REF);
    await show({ status: 'locked', endsIn: -D, items: [{ id: `paystack_${REF}`, tier: 'silver', periodFrom: Date.now() - 1000, periodTo: Date.now() + 30 * D, createdAt: Date.now() }] });
    expect((await screen.findByTestId('payment-received')).textContent).toMatch(/Silver is active now, until/);
  });

  it('not recorded yet: "confirming", never "received"', async () => {
    at(REF);
    await show({ items: [{ id: 'paystack_another', tier: 'gold', periodFrom: 1, periodTo: 2 }] });
    expect(await screen.findByTestId('payment-checking')).toBeTruthy();
    await waitFor(() => expect(payments).toHaveBeenCalled());
    expect(screen.queryByTestId('payment-received')).toBeNull();
  });

  it('a reference that isn\'t ours asks nothing', async () => {
    at('anything');
    await show();
    await new Promise((r) => setTimeout(r, 50));
    expect(payments).not.toHaveBeenCalled();
    expect(screen.queryByTestId('payment-checking')).toBeNull();
  });
});
