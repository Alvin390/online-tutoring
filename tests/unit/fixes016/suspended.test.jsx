import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import MaintenanceGate from '@shared/components/MaintenanceGate';
import { modesStore } from '@/shared/config/modesStore';

/**
 * 016Fixes / 04 — suspended by the platform owner: students and teachers see
 * "This school's account is suspended" (with the owner's message, if any);
 * the superadmin page is never covered. An API answer of 503 `suspended`
 * shows it at once. Suspended wins over maintenance.
 */

const at = (path) => render(
  <MemoryRouter initialEntries={[path]}>
    <MaintenanceGate><div data-testid="app">the app</div></MaintenanceGate>
  </MemoryRouter>
);

beforeEach(() => { modesStore.__reset(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('the suspended screen', () => {
  it('students and teachers see it, with the message', () => {
    act(() => modesStore.setFromRemote({ suspended: { message: 'Call the office about the account.' } }));
    for (const path of ['/', '/evening', '/dashboard', '/login']) {
      at(path);
      expect(screen.getByTestId('suspended-screen').textContent).toMatch(/This school.s account is suspended/);
      expect(screen.getByTestId('suspended-message').textContent).toBe('Call the office about the account.');
      expect(screen.queryByTestId('app')).toBeNull();
      cleanup();
    }
  });

  it('no message: a plain line', () => {
    act(() => modesStore.setFromRemote({ suspended: { message: null } }));
    at('/evening');
    expect(screen.queryByTestId('suspended-message')).toBeNull();
    expect(screen.getByTestId('suspended-screen').textContent).toMatch(/contact your school/);
  });

  it('the superadmin page is never covered', () => {
    act(() => modesStore.setFromRemote({ suspended: { message: null } }));
    at('/superadmin');
    expect(screen.getByTestId('app')).toBeTruthy();
  });

  it('wins over maintenance', () => {
    act(() => modesStore.setFromRemote({ suspended: { message: null }, maintenance: { message: 'x', until: null } }));
    at('/evening');
    expect(screen.getByTestId('suspended-screen')).toBeTruthy();
    expect(screen.queryByTestId('maintenance-screen')).toBeNull();
  });

  it('reactivated: the app again', () => {
    act(() => modesStore.setFromRemote({ suspended: { message: null } }));
    act(() => modesStore.setFromRemote({ suspended: null }));
    at('/evening');
    expect(screen.getByTestId('app')).toBeTruthy();
  });

  it('an API answer of 503 suspended shows it at once', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { code: 'suspended', message: 'Suspended for now.' } }), { status: 503, headers: { 'content-type': 'application/json' } })));
    const { apiPost } = await import('@/services/api/client');
    await expect(apiPost('/api/student/checkin', { session: 'evening' }, { retry: 0 })).rejects.toMatchObject({ code: 'suspended' });
    expect(modesStore.get().suspended).toMatchObject({ message: 'Suspended for now.' });
  });
});
