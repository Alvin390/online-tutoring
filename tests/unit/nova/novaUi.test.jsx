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

const { default: NovaLauncher, __resetNovaIntro } = await import('../../../src/features/nova/NovaLauncher.jsx');
const { NovaReplyCard } = await import('../../../src/features/nova/cards/NovaCards.jsx');
const { headerStatus } = await import('../../../src/features/nova/NovaPanel.jsx');
const { loadHistory, saveHistory, turnsFor, HISTORY_KEY } = await import('../../../src/features/nova/useNovaChat.js');
const { NOVA_CAPABILITIES: CLIENT_CAPS } = await import('../../../src/features/nova/capabilities.js');
const { NOVA_CAPABILITIES: SERVER_CAPS } = await import('../../../api/_lib/nova/smallTalk.js');
const { WELCOME_TEXT } = await import('../../../src/features/nova/NovaWelcome.jsx');
const { registerRoster, registerStudentOpener } = await import('../../../src/features/nova/roster/rosterBridge.js');
const { redactTurns } = await import('../../../src/features/nova/roster/redact.js');
const { rosterRecords } = await import('../../../src/features/nova/roster/rosterView.js');

beforeEach(() => {
  authState = { user: { uid: 't' }, isTeacher: true, isSuperadmin: false, role: 'teacher' };
  flags = { 'nova.enabled': true, 'fees.enabled': true };
  billingState = { isLocked: false, isExpired: false };
  sessionStorage.clear();
  localStorage.clear();
  askNova.mockReset();
  sendNovaFeedback.mockClear();
  registerRoster(() => null);
  registerStudentOpener(null);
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

describe('the button', () => {
  beforeEach(() => __resetNovaIntro());
  it('carries an Ask Nova label that screen readers skip', () => {
    at('/dashboard');
    const pill = button().querySelector('.nova-launcher-pill');
    expect(pill.textContent).toBe('Ask Nova');
    expect(pill.getAttribute('aria-hidden')).toBe('true');
    expect(button().getAttribute('aria-label')).toBe('Ask Nova, your assistant');
  });
  it('slides the label out once per page load, not again after closing Nova', async () => {
    at('/dashboard');
    expect(button().classList.contains('nova-launcher-intro')).toBe(true);
    fireEvent.click(button());
    await screen.findByRole('dialog', { name: 'Nova, your assistant' });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect((await screen.findByRole('button', { name: 'Ask Nova, your assistant' })).classList.contains('nova-launcher-intro')).toBe(false);
  });
  it('a second launcher in the same page load does not replay it', () => {
    const first = at('/dashboard');
    first.unmount();
    at('/dashboard');
    expect(button().classList.contains('nova-launcher-intro')).toBe(false);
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
    expect(loadHistory('t')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    expect(loadHistory('t')).toEqual([]);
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

// ---------------------------------------------------------------- 021Fixes / 06
const st = (id, studentName, extra = {}) => ({ id, studentName, parentPhone: id, class: 'Form 2', ...extra });
const ROSTER = {
  loading: false,
  tabs: [{ id: 'morning', name: 'Morning' }, { id: 'evening', name: 'Evening' }],
  sessions: [{ id: 'morning', name: 'Morning' }, { id: 'evening', name: 'Evening' }],
  studentsBySession: {
    morning: [
      st('254711000001', 'Brian Otieno', { blocked: true, blockReason: 'Left the class', feeBalance: 1500, admissionNumber: '4071' }),
      st('254711000002', 'Grace Wanjiru', { feeBalance: 0 }),
    ],
    evening: [st('254711000004', 'Brian Kamau', { feeBalance: 200 })],
  },
  staffBySession: { morning: [], evening: [] },
  pendingApprovals: [st('254733000001', 'Faith Waiting', { approvalStatus: 'pending' })],
};
const NAME_WORDS = ['brian', 'otieno', 'grace', 'wanjiru', 'kamau', 'achieng'];
const PHONE_DIGITS = ['711000001', '711000002', '711000004'];
const leaks = (payload) => {
  const text = JSON.stringify(payload).toLowerCase();
  return [...NAME_WORDS.filter((w) => text.includes(w)), ...PHONE_DIGITS.filter((d) => text.includes(d))];
};
const silver = { features: { fees: true, feePayments: true, feeBlocks: true } };
const bronze = { features: { fees: false } };
const cardFor = (reply, map, ctx = {}) => render(
  <MemoryRouter>
    <NovaReplyCard reply={reply} map={map} ctx={{ plan: silver, flags: { 'fees.enabled': true }, ...ctx }} onAsk={() => {}} onPick={() => {}} onNone={() => {}} onHelp={() => {}} onFeedback={null} />
  </MemoryRouter>
);
const tokenFor = (text) => redactTurns([{ role: 'teacher', text }], rosterRecords(ROSTER).all).map;

describe('no name or number leaves the browser (the phase 06 gate)', () => {
  it('in the question, the earlier turns, a chip, and a mismatch report', async () => {
    registerRoster(() => ROSTER);
    askNova.mockImplementation(async ({ messages }) => ({ type: 'steps', text: `Noted ${messages.at(-1).text}`, steps: [], notes: [{ id: 'blocking', title: 'Blocking', availability: 'available' }] }));
    const box = await askOnce('/dashboard/students', 'Grace Wanjiru said 0711000001 is Brian Otieno, is he blocked?');
    await waitFor(() => expect(askNova).toHaveBeenCalledTimes(1));
    fireEvent.change(box, { target: { value: 'and how do I unblock Brian Kamau?' } });
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
    await waitFor(() => expect(askNova).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getAllByRole('button', { name: "Doesn't match my screen" }).at(-1));
    // Billing: the dashboard (and its roster) is gone, the chat is not.
    registerRoster(() => null);
    fireEvent.change(box, { target: { value: "and what's Brian Otieno's balance?" } });
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
    await waitFor(() => expect(askNova).toHaveBeenCalledTimes(3));
    fireEvent.click(screen.getAllByRole('button', { name: "Doesn't match my screen" }).at(-1));
    expect(sendNovaFeedback).toHaveBeenCalledTimes(2);
    for (const [payload] of [...askNova.mock.calls, ...sendNovaFeedback.mock.calls]) expect(leaks(payload)).toEqual([]);
    expect(askNova.mock.calls[1][0].messages.map((m) => m.text)).toEqual([
      '[S2] said [S1] is [S3], is he blocked?',
      'Noted [S2] said [S1] is [S3], is he blocked?',
      'and how do I unblock [S4]?',
    ]);
    // The teacher still reads the names.
    expect(screen.getAllByText(/Noted Grace Wanjiru said 0711000001 is Brian Otieno/).length).toBeGreaterThan(0);
  });
});

describe('student cards', () => {
  const blocked = (map) => ({ type: 'student', text: "Here's what your dashboard shows for [S1].", students: ['S1'], focus: 'status' });
  it('show the record, with the block reason and the name the teacher typed', () => {
    registerRoster(() => ROSTER);
    const map = tokenFor('is Brian Otieno blocked');
    cardFor(blocked(map), map);
    expect(screen.getByText("Here's what your dashboard shows for Brian Otieno.")).toBeTruthy();
    expect(screen.getByText(/Blocked/)).toBeTruthy();
    expect(screen.getByText(/Left the class/)).toBeTruthy();
    expect(screen.getByText(/Morning · Form 2/)).toBeTruthy();
  });
  it('Silver with fees on shows the balance; Bronze never does', () => {
    registerRoster(() => ROSTER);
    const map = tokenFor('Brian Otieno');
    const { unmount } = cardFor(blocked(map), map);
    expect(screen.getByText(/KES 1,500/)).toBeTruthy();
    unmount();
    cardFor(blocked(map), map, { plan: bronze });
    expect(screen.queryByText(/KES 1,500/)).toBeNull();
  });
  it('the admission number only with admission numbers switched on; the phone masked unless asked', () => {
    registerRoster(() => ROSTER);
    const map = tokenFor('Brian Otieno');
    const { unmount } = cardFor(blocked(map), map);
    expect(screen.queryByText(/4071/)).toBeNull();
    expect(screen.getByText('07•• ••• 001')).toBeTruthy();
    unmount();
    cardFor({ ...blocked(map), focus: 'phone' }, map, { flags: { 'fees.enabled': true, 'checkin.admissionNumbers': true } });
    expect(screen.getByText(/4071/)).toBeTruthy();
    expect(screen.getByText('0711000001')).toBeTruthy();
  });
  it('two students with the name: ask which, never guess; choosing shows that one only', () => {
    registerRoster(() => ROSTER);
    const map = tokenFor('is brian blocked');
    cardFor(blocked(map), map);
    expect(screen.queryByText(/Left the class/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Brian Kamau/ }));
    expect(screen.getByText(/Evening · Form 2/)).toBeTruthy();
    expect(screen.queryByText(/Left the class/)).toBeNull();
  });
  it('Open shows the student in the dashboard, only where the dashboard can', () => {
    registerRoster(() => ROSTER);
    const map = tokenFor('Brian Otieno');
    const { unmount } = cardFor(blocked(map), map);
    expect(screen.queryByRole('button', { name: 'Open' })).toBeNull();
    unmount();
    const open = vi.fn();
    registerStudentOpener(open);
    cardFor(blocked(map), map);
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ studentName: 'Brian Otieno', __session: 'morning' }));
  });
  it('off the dashboard, or a number nobody has', () => {
    const map = tokenFor('Brian Otieno');
    const { unmount } = cardFor(blocked(map), map);
    expect(screen.getByText(/Open the Students tab and ask me again/)).toBeTruthy();
    unmount();
    registerRoster(() => ROSTER);
    const none = tokenFor('who is 0799000000');
    cardFor(blocked(none), none);
    expect(screen.getByText(/couldn't find a student with that number/)).toBeTruthy();
  });
  it('while the roster is still loading', () => {
    registerRoster(() => ({ ...ROSTER, loading: true }));
    const map = tokenFor('Brian Otieno');
    cardFor(blocked(map), map);
    expect(screen.getByText(/still loading/)).toBeTruthy();
  });
});

describe('count cards', () => {
  it('count what the dashboard shows, name a few, and link to the filter', () => {
    registerRoster(() => ROSTER);
    cardFor({ type: 'count', text: "Here's the count from your dashboard.", count: { status: 'owing' } }, {});
    expect(screen.getByText(/2 students owe fees/)).toBeTruthy();
    expect(screen.getByText(/Brian Otieno, Brian Kamau/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Show them' }).getAttribute('href')).toBe('/dashboard/students?status=owes&scope=all');
  });
  it('waiting is the Approvals count', () => {
    registerRoster(() => ROSTER);
    cardFor({ type: 'count', text: 'x', count: { status: 'waiting' } }, {});
    expect(screen.getByText(/1 student is waiting for approval/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Show them' }).getAttribute('href')).toBe('/dashboard/approvals');
  });
  it('none right now', () => {
    registerRoster(() => ({ ...ROSTER, studentsBySession: { morning: [], evening: [] } }));
    cardFor({ type: 'count', text: 'x', count: { status: 'blocked' } }, {});
    expect(screen.getByText(/No students are blocked right now/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Show them' })).toBeNull();
  });
});

describe('history belongs to one login', () => {
  it('another teacher on the same browser tab starts empty', () => {
    saveHistory([{ id: '1', role: 'teacher', text: 'is Brian blocked' }], 'teacher-a');
    expect(loadHistory('teacher-a')).toHaveLength(1);
    expect(loadHistory('teacher-b')).toEqual([]);
    expect(sessionStorage.getItem(HISTORY_KEY)).toBeNull();
  });
});

describe('the phone look (022Fixes / 03)', () => {
  it('the header status reads like a messenger', () => {
    expect(headerStatus({})).toBe('online');
    expect(headerStatus({ sending: true })).toBe('typing…');
    expect(headerStatus({ problem: { status: "Can't reach Nova" } })).toBe("Can't reach Nova");
    expect(headerStatus({ resting: '3:00 am' })).toBe('resting until 3:00 am');
    expect(headerStatus({ sending: true, problem: { status: 'Busy' } })).toBe('typing…');
  });

  it('keeps the AI disclosure, and shows typing while Nova answers', async () => {
    let finish;
    askNova.mockReturnValue(new Promise((r) => { finish = r; }));
    await askOnce('/dashboard');
    expect(screen.getByText('Nova is an AI assistant and may make mistakes.')).toBeTruthy();
    expect(screen.getByText('typing…')).toBeTruthy();
    await act(async () => { finish({ type: 'answer', text: 'Done.', notes: [] }); });
    expect(screen.getByText('online')).toBeTruthy();
  });

  it('the frame carries the status bar and the decorative nav bar', async () => {
    await askOnce('/dashboard');
    const panel = screen.getByRole('dialog', { name: 'Nova, your assistant' });
    expect(panel.querySelector('.nova-statusbar')).toBeTruthy();
    expect(panel.querySelector('.nova-navbar[aria-hidden="true"]')).toBeTruthy();
    expect(panel.querySelector('.nova-screen .nova-composer')).toBeTruthy();
  });
});
