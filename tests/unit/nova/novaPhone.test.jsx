import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, act, cleanup } from '@testing-library/react';
import { batteryLevel, signalBars, clockText, NovaStatusBar, NovaNavBar } from '../../../src/features/nova/NovaPhoneChrome.jsx';

afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('the phone chrome (022Fixes / 02)', () => {
  it('battery follows questions left; full before the first answer', () => {
    expect(batteryLevel(null)).toBe(1);
    expect(batteryLevel({ left: 30, share: 60 })).toBe(0.5);
    expect(batteryLevel({ left: 0, share: 60 })).toBe(0);
    expect(batteryLevel({ left: 90, share: 60 })).toBe(1);
    expect(batteryLevel({ left: 5, share: 0 })).toBe(0);
  });

  it('signal drops when Nova cannot be reached', () => {
    expect(signalBars(null)).toBe(4);
    expect(signalBars({ kind: 'network' })).toBe(0);
    expect(signalBars({ kind: 'busy' })).toBe(2);
    expect(signalBars({ kind: 'error' })).toBe(4);
  });

  it('the clock reads Nairobi time, without am or pm', () => {
    expect(clockText(new Date('2026-12-12T12:04:30Z'))).toBe('3:04');
    expect(clockText(new Date('2026-12-12T21:00:00Z'))).toBe('12:00');
  });

  it('the clock ticks while open, and stops when closed', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(new Date('2026-12-12T12:04:30Z'));
    const { unmount } = render(<NovaStatusBar quota={null} failed={null} />);
    expect(screen.getByText('3:04')).toBeTruthy();
    act(() => { vi.advanceTimersByTime(31_000); });
    expect(screen.getByText('3:05')).toBeTruthy();
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('tells a screen reader what the icons mean', () => {
    render(<NovaStatusBar quota={{ left: 0, share: 60 }} failed={{ kind: 'network' }} />);
    expect(screen.getByRole('img', { name: 'No connection, 0 questions left today' })).toBeTruthy();
    cleanup();
    render(<NovaStatusBar quota={null} failed={null} />);
    expect(screen.getByRole('img', { name: 'Online' })).toBeTruthy();
  });

  it('the nav bar is decoration only', () => {
    const { container } = render(<NovaNavBar />);
    const bar = container.firstChild;
    expect(bar.getAttribute('aria-hidden')).toBe('true');
    expect(bar.querySelectorAll('button, a, input, [tabindex]').length).toBe(0);
    expect(bar.children.length).toBe(3);
  });
});
