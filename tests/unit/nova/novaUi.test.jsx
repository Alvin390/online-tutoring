import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { statSync } from 'node:fs';

/**
 * 021Fixes / 05 — Nova's chat window: where the button shows, the cards
 * (everything from structured fields, nothing in `text` ever a link), the
 * history in sessionStorage and the one-time welcome.
 */
let authState;
let flags;
vi.mock('@features/auth/context/AuthContext', () => ({ useAuthState: () => authState }));
vi.mock('@shared/config/FlagsContext', () => ({
  useFlag: (k) => flags[k] === true,
  useFlags: () => flags,
}));
vi.mock('@features/billing/hooks/usePlan', () => ({ usePlan: () => ({ tier: 'silver', features: { fees: true, feePayments: true, feeBlocks: true, bulkSms: true, nova: true, basicBlocks: true, sessions: true, calendar: true, whatsappOneToOne: true }, has: () => true }) }));
let billingState;
vi.mock('@features/billing/context/billingContextValue', () => ({ useOptionalBilling: () => billingState }));
const askNova = vi.fn();
const sendNovaFeedback = vi.fn(async () => ({ ok: true }));
vi.mock('@services/api/nova', () => ({ askNova: (...a) => askNova(...a), sendNovaFeedback: (...a) => sendNovaFeedback(...a) }));

const { default: NovaLauncher } = await import('../../../src/features/nova/NovaLauncher.jsx');
const { NovaReplyCard } = await import('../../../src/features/nova/cards/NovaCards.jsx');
const { loadHistory, saveHistory, turnsFor, HISTORY_KEY } = await import('../../../src/features/nova/useNovaChat.js');
const { NOVA_CAPABILITIES: CLIENT_CAPS } = await import('../../../src/features/nova/capabilities.js');
const { NOVA_CAPABILITIES: SERVER_CAPS } = await import('../../../api/_lib/nova/smallTalk.js');
const { WELCOME_TEXT } = await import('../../../src/features/nova/NovaWelcome.jsx');

beforeEach(() => {
  authState = { user: { uid: 't' }, isTeacher: true, isSuperadmin: false, role: 'teacher' };
  flags = { 'nova.enabled': true, 'fees.enabled': true };
  billingState = { isLocked: false, isExpired: false };
  sessionStorage.clear();
  localStorage.clear();
  askNova.mockReset();
});

const at = (path) => render(<MemoryRouter initialEntries={[path]}><NovaLauncher /></MemoryRouter>);
const button = () => screen.queryByRole('button', { name: 'Ask Nova, your assistant' });

describe('where the button shows', () => {
  it.each(['/dashboard', '/dashboard/fees', '/billing'])('on %s', (path) => {
    at(path);
    expect(button()).not.toBeNull();
  });
  it.each(['/superadmin', '/login', '/my-class', '/'])('never on %s', (path) => {
    at(path);
    expect(button()).toBeNull();
  });
  it('not with Nova switched off, nor for a student', () => {
    flags = { 'nova.enabled': false };
    at('/dashboard');
    expect(button()).toBeNull();
  });
  it('not for a student login', () => {
    authState = { user: { uid: 'st' }, isTeacher: false, isSuperadmin: false, role: 'student' };
    at('/dashboard');
    expect(button()).toBeNull();
  });
  it('for a superadmin on the dashboard', () => {
    authState = { user: { uid: 's' }, isTeacher: true, isSuperadmin: true, role: 'superadmin' };
    at('/dashboard/students');
    expect(button()).not.toBeNull();
  });
  it('loads the panel only when pressed', async () => {
    at('/dashboard');
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(button());
    expect(await screen.findByRole('dialog', { name: /Nova/ })).toBeTruthy();
  });
});

describe('the cards', () => {
  const noop = () => {};
  const card = (reply, extra = {}) => render(<MemoryRouter><NovaReplyCard reply={reply} onAsk={noop} onPick={noop} onNone={noop} onHelp={noop} onFeedback={noop} {...extra} /></MemoryRouter>);
  it('a locked feature shows its plan, the live price and a link to Billing', () => {
    card({ type: 'locked', text: 'Fee balances come with Silver.', steps: [], notes: [{ id: 'fee-balances', title: 'Fee balances', availability: 'locked_plan', requiredPlan: 'silver', priceKes: 3000 }] });
    expect(screen.getByText('On Silver · KES 3,000 a month')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'See plans' }).getAttribute('href')).toBe('/billing');
  });
  it('never turns text into a link or HTML', () => {
    const { container } = card({ type: 'answer', text: 'Go <a href="https://evil.example">here</a>', steps: [], notes: [] });
    expect(container.querySelector('a[href^="https://evil"]')).toBeNull();
    expect(container.textContent).toContain('<a href="https://evil.example">here</a>');
  });
  it('numbered steps come from the steps field', () => {
    card({ type: 'steps', text: 'Block a student.', steps: ['Tick the student.', 'Press Block selected.'], notes: [] });
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Tick the student.', 'Press Block selected.']);
  });
  it('a cool-down says when Nova is back, in Nairobi time', () => {
    card({ type: 'steps', text: 'x', steps: [], notes: [], cooldown: true, quota: { left: 0, resetsAt: '2026-12-12T00:00:00.000Z' } });
    expect(screen.getByText(/resting until 3:00/i)).toBeTruthy();
  });
  it('clarify shows each note as a chip, and None of these', () => {
    const onPick = vi.fn();
    const onNone = vi.fn();
    card({ type: 'clarify', text: 'Did you mean one of these?', steps: [], notes: [{ id: 'invoices', title: 'Invoices', availability: 'available' }] }, { onPick, onNone });
    fireEvent.click(screen.getByRole('button', { name: 'Invoices' }));
    expect(onPick).toHaveBeenCalledWith('invoices', 'Invoices');
    fireEvent.click(screen.getByRole('button', { name: 'None of these' }));
    expect(onNone).toHaveBeenCalled();
  });
  it('a gap offers Report a problem and Request a feature', () => {
    const onHelp = vi.fn();
    card({ type: 'gap', text: "I don't know that one yet, sorry.", steps: [], notes: [] }, { onHelp });
    fireEvent.click(screen.getByRole('button', { name: 'Request a feature' }));
    expect(onHelp).toHaveBeenCalledWith('feature');
  });
});

describe('history and welcome', () => {
  it('lives in sessionStorage, at most 30 messages', () => {
    saveHistory(Array.from({ length: 40 }, (_, i) => ({ id: String(i), role: 'teacher', text: `q${i}` })));
    expect(loadHistory()).toHaveLength(30);
    expect(loadHistory()[0].text).toBe('q10');
    sessionStorage.clear();
    expect(loadHistory()).toEqual([]);
    expect(HISTORY_KEY).toBe('nova:chat:v1');
  });
  it('sends the last turns and keeps the reply', async () => {
    askNova.mockResolvedValue({ type: 'steps', text: 'Tick the student.', steps: [], notes: [], quota: { left: 50, share: 60, low: false, resetsAt: '2026-12-12T00:00:00.000Z' } });
    localStorage.setItem('nova:welcomed:v1', '1');
    at('/dashboard/students');
    fireEvent.click(button());
    const box = await screen.findByRole('textbox', { name: /message/i });
    fireEvent.change(box, { target: { value: 'how do I block a student' } });
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
    await waitFor(() => expect(screen.getByText('Tick the student.')).toBeTruthy());
    expect(askNova.mock.calls[0][0]).toMatchObject({ messages: [{ role: 'teacher', text: 'how do I block a student' }], page: { tab: 'students' } });
    expect(loadHistory()).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    expect(loadHistory()).toEqual([]);
  });
  it('a network error keeps the question in the box to try again', async () => {
    askNova.mockRejectedValue(new Error('offline'));
    localStorage.setItem('nova:welcomed:v1', '1');
    at('/dashboard');
    fireEvent.click(button());
    const box = await screen.findByRole('textbox', { name: /message/i });
    fireEvent.change(box, { target: { value: 'how do I block a student' } });
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/Can't reach Nova right now/));
    expect(box.value).toBe('how do I block a student');
  });
  it('the welcome shows once, and tells the truth about what is kept', async () => {
    at('/dashboard');
    fireEvent.click(button());
    expect(await screen.findByText(/Hi, I'm Nova!/)).toBeTruthy();
    expect(WELCOME_TEXT).not.toMatch(/aren't stored|not stored/);
    expect(WELCOME_TEXT).toMatch(/kept, with numbers and codes removed/);
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    expect(localStorage.getItem('nova:welcomed:v1')).toBe('1');
  });
});

const askOnce = async (path, text = 'how do I block a student') => {
  localStorage.setItem('nova:welcomed:v1', '1');
  at(path);
  fireEvent.click(button());
  const box = await screen.findByRole('textbox', { name: /message/i });
  fireEvent.change(box, { target: { value: text } });
  await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
  return box;
};
const apiError = (status, code) => Object.assign(new Error(code), { status, code });

describe('when Nova cannot answer', () => {
  it('busy (429): says to wait a moment, and keeps the question', async () => {
    askNova.mockRejectedValue(apiError(429, 'nova_busy'));
    const box = await askOnce('/dashboard');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/busy/i));
    expect(box.value).toBe('how do I block a student');
  });
  it('switched off (403): says so, with no Try again', async () => {
    askNova.mockRejectedValue(apiError(403, 'nova_off'));
    await askOnce('/dashboard');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/switched off/i));
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });
  it('waits longer than the server’s slowest answer', async () => {
    const { NOVA_TIMEOUT_MS } = await vi.importActual('../../../src/services/api/nova.js');
    expect(NOVA_TIMEOUT_MS).toBeGreaterThanOrEqual(30_000);
  });
});

describe('an expired school', () => {
  it('offers the billing starters, like a locked one', async () => {
    billingState = { isLocked: false, isExpired: true };
    localStorage.setItem('nova:welcomed:v1', '1');
    at('/dashboard/students');
    fireEvent.click(button());
    expect(await screen.findByRole('button', { name: 'How do I renew my plan?' })).toBeTruthy();
  });
});

describe('the conversation sent to the server', () => {
  it('sends the question a chip stood for, never the chip title', () => {
    const turns = turnsFor([
      { id: '1', role: 'teacher', text: 'the bill thing', sent: 'the bill thing' },
      { id: '2', role: 'nova', reply: { type: 'clarify', text: 'Did you mean one of these?' } },
      { id: '3', role: 'teacher', text: 'Invoices', sent: 'the bill thing' },
    ]);
    expect(turns.filter((t) => t.role === 'teacher').map((t) => t.text)).toEqual(['the bill thing', 'the bill thing']);
  });
  it('returns focus to the Nova button on close', async () => {
    localStorage.setItem('nova:welcomed:v1', '1');
    at('/dashboard');
    fireEvent.click(button());
    fireEvent.click(await screen.findByRole('button', { name: 'Close Nova' }));
    await waitFor(() => expect(document.activeElement).toBe(button()));
  });
});

describe('help prefill', () => {
  it('writes the question into an empty draft, and never over what the teacher typed', async () => {
    const { prefillDraft, loadDraft, saveDraft } = await import('../../../src/features/reports/utils/reportDraft.js');
    prefillDraft('feature', 'I asked Nova: "x"');
    expect(loadDraft()).toMatchObject({ tab: 'feature', feature: { description: 'I asked Nova: "x"' } });
    saveDraft({ ...loadDraft(), bug: { ...loadDraft().bug, description: 'my own words' } });
    prefillDraft('bug', 'I asked Nova: "y"');
    expect(loadDraft()).toMatchObject({ tab: 'bug', bug: { description: 'my own words' } });
  });
});

describe('parity and assets', () => {
  it('the welcome uses the same capability list as the server', () => {
    expect(JSON.parse(JSON.stringify(CLIENT_CAPS))).toEqual(JSON.parse(JSON.stringify(SERVER_CAPS)));
  });
  it('ships small avatars', () => {
    for (const n of [64, 128, 256]) expect(statSync(`public/nova/nova-${n}.webp`).size).toBeLessThanOrEqual(25 * 1024);
  });
});
