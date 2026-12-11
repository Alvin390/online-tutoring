import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

/**
 * 021Fixes / 06: the dashboard hands Nova a getter for what it already holds.
 * No new listener, nothing re-rendered; gone when the dashboard unmounts.
 */
let rosterCallbacks;
let subscriptions;
beforeEach(() => {
  vi.resetModules();
  rosterCallbacks = new Map();
  subscriptions = 0;
  vi.doMock('@services/firebase/firestore', () => ({
    subscribeToStudents: (id, cb) => { subscriptions += 1; rosterCallbacks.set(id, cb); return () => {}; },
    subscribeToPendingApprovals: (cb) => { cb([{ id: '+254700000009', studentName: 'Waiting One', approvalStatus: 'pending' }]); return () => {}; },
    getZoomLinks: vi.fn().mockResolvedValue({}),
    subscribeToClassLink: () => () => {},
    blockStudent: vi.fn(), unblockStudent: vi.fn(), approveReceipt: vi.fn(), declineReceipt: vi.fn(),
  }));
  vi.doMock('@features/sessions/hooks/useSessions', () => ({
    useSessions: () => ({ sessions: [{ id: 'morning', name: 'Morning', active: true }], loading: false }),
  }));
  vi.doMock('@shared/config/FlagsContext', () => ({ useFlag: () => true }));
  vi.doMock('@/context/ToastContext', () => ({ useToast: () => ({ showSuccess: vi.fn(), showError: vi.fn() }) }));
});

describe('the roster feed', () => {
  it('reads the live roster, with no new listener, and stops on unmount', async () => {
    const { getRoster } = await import('../../../src/features/nova/roster/rosterBridge.js');
    const { useDashboard } = await import('@features/dashboard/hooks/useDashboard');
    const { unmount } = renderHook(() => useDashboard());
    act(() => rosterCallbacks.get('morning')([{ id: '+254700000001', studentName: 'Person One', class: 'Form 3' }]));
    const roster = getRoster();
    expect(roster.studentsBySession.morning.map((s) => s.studentName)).toEqual(['Person One']);
    expect(roster.tabs.map((t) => t.id)).toEqual(['morning']);
    expect(roster.pendingApprovals).toHaveLength(1);
    expect(roster.loading).toBe(false);
    expect(subscriptions).toBe(1);
    act(() => rosterCallbacks.get('morning')([]));
    expect(getRoster().studentsBySession.morning).toEqual([]);
    unmount();
    expect(getRoster()).toBeNull();
  });
});
