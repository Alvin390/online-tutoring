import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, act, cleanup } from '@testing-library/react';
import { renderSessionPage, unmockSessionPage } from '../fixes002/sessionPageHarness';

/**
 * 015Fixes / 01 — a registration refused because its M-Pesa message was
 * already used: the student sees the server's words (never whose), and the
 * form stays, with their typing.
 */

const WORDS = 'This M-Pesa message has already been used. Paste the message for your own payment, or ask your teacher.';
const refusal = (code, message, status = 409) => Object.assign(new Error(message), { name: 'ApiError', code, status });
const click = async (name) => { await act(async () => { fireEvent.click(await screen.findByRole('button', { name }, { timeout: 5000 })); }); };

beforeEach(() => vi.resetModules());
afterEach(() => { cleanup(); unmockSessionPage(); });

describe('registration refused: mpesa_used', { timeout: 20_000 }, () => {
  it('shows the words and keeps the form', async () => {
    const { api, toast } = await renderSessionPage({
      requireApproval: true,
      api: { registerStudentApi: vi.fn().mockRejectedValue(refusal('mpesa_used', WORDS)) },
    });
    await click('Check in');
    while (!api.registerStudentApi.mock.calls.length) await click('Register'); // eslint-disable-line no-await-in-loop
    expect(toast.showError).toHaveBeenCalledWith(WORDS);
    expect(toast.showError).not.toHaveBeenCalledWith('Registration failed. Please try again.');
    expect(screen.getByTestId('register')).toBeTruthy();
  });
});
