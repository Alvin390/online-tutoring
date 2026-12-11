import { useState, useEffect, useCallback, useMemo, useRef, startTransition } from 'react';
import {
  subscribeToStudents,
  subscribeToPendingApprovals,
  getZoomLinks,
  subscribeToClassLink,
  blockStudent as blockStudentService,
  unblockStudent as unblockStudentService,
  approveReceipt as approveReceiptService,
  declineReceipt as declineReceiptService,
} from '@services/firebase/firestore';
import { setClassLink, decideApproval } from '@services/api/teacher';
import { removeStudent, updateStudentRecord } from '@services/api/sessions';
import { approveReceiptWithPayment } from '@services/api/fees';
import { useSessions } from '@features/sessions/hooks/useSessions';
import { FALLBACK_SESSIONS } from '@shared/constants/sessions';
import { useFlag } from '@shared/config/FlagsContext';
import { useToast } from '@/context/ToastContext';
import logger from '@utils/logger';
import { trackStudentDelete, trackCSVExport } from '@utils/analytics';
import { buildStudentsPdf } from './studentsPdf';
import { splitStaff } from '../staff/splitStaff';
import { registerRoster } from '@features/nova/roster/rosterBridge';

// jsPDF is NOT imported statically — see exportToPDF. Phase 10 item 8.

export const useDashboard = () => {
  /**
   * Students, keyed by session id — Phase 10.
   *
   * Replaces the two hardcoded `morningStudents` / `eveningStudents` arrays and
   * their two fixed listeners. This is the Phase 05 gap: a teacher could create
   * a third session and register students into it, but those students never
   * appeared on the dashboard, because nothing was listening to their
   * collection.
   *
   * One listener per ACTIVE session, created and torn down as the session list
   * changes. Deactivating a session now removes its listener rather than
   * leaking it — the plan's "Unsubscribe Properly" item.
   */
  const [studentsBySession, setStudentsBySession] = useState({});
  // 007Fixes / 09: staff, split from the same snapshots ("on the side").
  const [staffBySession, setStaffBySession] = useState({});
  const [pendingApprovals, setPendingApprovals] = useState([]);
  const [classLinkDocs, setClassLinkDocs] = useState({});
  const [legacyLinks, setLegacyLinks] = useState({});
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTabState] = useState(() => {
    try { return sessionStorage.getItem('dashboard.activeTab'); } catch { return null; }
  });
  const feesEnabled = useFlag('fees.enabled');
  // 015Fixes / 04: with one M-Pesa message one use, every approval goes through
  // the server (the final check), also where fees are off.
  const oneUseMpesa = useFlag('payments.oneUsePerMpesa');
  const { showSuccess, showError } = useToast();

  // Phase 13 / 02 D1: an empty list on the dashboard triggers the server-side
  // bootstrap of the default sessions.
  const { sessions: allSessions, loading: sessionsLoading } = useSessions({ bootstrap: true });

  /**
   * Every session the dashboard knows about — active AND hidden (Phase 13 /
   * 02 D7), because a hidden session can still hold students the teacher needs
   * to see. Until the bootstrap has created the default documents, the two
   * original sessions stand in, exactly as SessionRoutePage falls back for the
   * student side.
   */
  const sessions = useMemo(() => {
    if (allSessions.length > 0) return allSessions;
    return sessionsLoading ? [] : FALLBACK_SESSIONS;
  }, [allSessions, sessionsLoading]);

  const sessionIds = useMemo(() => sessions.map((s) => s.id), [sessions]);

  // Joined into a primitive so the effect below depends on the CONTENT of the
  // list rather than the array identity, which changes on every snapshot.
  const sessionKey = sessionIds.join(',');

  const unsubscribers = useRef(new Map());

  /**
   * Payment notifications — Phase 13 / 04 D2. Uses the student listeners the
   * dashboard already holds: a student's `lastPaymentAt` moving forward means
   * money just landed (an M-Pesa callback, or a payment recorded elsewhere).
   * The first snapshot of each session only records the baseline, so opening
   * the dashboard never replays old payments. No extra listeners.
   */
  const lastPaymentSeen = useRef(new Map());
  const notifyPayment = useRef(null);
  notifyPayment.current = (name) => showSuccess(`Payment received for ${name}.`, 'Fees');


  useEffect(() => {
    const ids = sessionKey ? sessionKey.split(',') : [];
    const live = unsubscribers.current;

    // Tear down listeners for sessions that are gone or newly inactive.
    for (const [id, unsubscribe] of live.entries()) {
      if (!ids.includes(id)) {
        unsubscribe();
        live.delete(id);
        const without = (prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        };
        setStudentsBySession(without);
        setStaffBySession(without);
      }
    }

    // Open listeners for sessions we are not yet watching.
    for (const id of ids) {
      if (live.has(id)) continue;
      live.set(
        id,
        subscribeToStudents(id, (students) => {
          const seen = lastPaymentSeen.current;
          const baseline = !seen.has(id);
          if (baseline) seen.set(id, new Map());
          const bySession = seen.get(id);
          for (const student of students) {
            const at = student.lastPaymentAt?.toMillis?.() ?? null;
            const before = bySession.get(student.id);
            if (!baseline && at && bySession.has(student.id) && (before == null || at > before)) {
              notifyPayment.current?.(student.studentName ?? 'a student');
            }
            bySession.set(student.id, at);
          }
          // 007Fixes / 09: one pass splits the snapshot. Everything that reads
          // studentsBySession (counts, cards, search, filters, partial line,
          // duplicates, export, selection) then never sees staff.
          const split = splitStaff(students);
          setStudentsBySession((prev) => ({ ...prev, [id]: split.students }));
          setStaffBySession((prev) => ({ ...prev, [id]: split.staff }));
          setLoading(false);
        })
      );
    }

    if (ids.length === 0 && !sessionsLoading) setLoading(false);
  }, [sessionKey, sessionsLoading]);

  // Unmount: close every listener. Held in a ref rather than state so this
  // cleanup cannot run against a stale copy.
  useEffect(() => {
    const live = unsubscribers.current;
    return () => {
      for (const unsubscribe of live.values()) unsubscribe();
      live.clear();
    };
  }, []);

  /**
   * Tabs (Phase 13 / 02 D7): active sessions in the teacher's order, then any
   * hidden session that still has students.
   */
  const tabs = useMemo(() => {
    const active = sessions.filter((s) => s.active !== false);
    const hiddenWithStudents = sessions.filter(
      (s) => s.active === false && (studentsBySession[s.id]?.length ?? 0) > 0
    );
    return [...active, ...hiddenWithStudents];
  }, [sessions, studentsBySession]);

  // The remembered tab if it still exists, else the first one.
  const currentTab = tabs.some((t) => t.id === activeTab) ? activeTab : (tabs[0]?.id ?? null);

  const setActiveTab = useCallback((id) => {
    // Phase 13 / 08 B2: a transition, so rendering a large class's table
    // never blocks the click that asked for it (the tab responds at once).
    startTransition(() => setActiveTabState(id));
    try { sessionStorage.setItem('dashboard.activeTab', id); } catch { /* storage unavailable */ }
  }, []);

  // Pending approvals — one collection-group listener across all sessions.
  useEffect(() => {
    // 007Fixes / 09: staff are approved when marked; this drops any that are not.
    const unsubscribe = subscribeToPendingApprovals((list) => setPendingApprovals(splitStaff(list).students));
    return () => unsubscribe();
  }, []);

  /**
   * Class links — Phase 13 / 02 D3/D4.
   *
   * One live listener per session on `sessions/{slug}/private/classLink`, the
   * single link store, opened and closed with the session list — so a session
   * created a moment ago gets its link slot immediately, and a link saved from
   * another tab appears without a reload.
   */
  useEffect(() => {
    const ids = sessionKey ? sessionKey.split(',') : [];
    const unsubscribers = ids.map((id) =>
      subscribeToClassLink(id, (link) => {
        setClassLinkDocs((prev) => ({ ...prev, [id]: link }));
      })
    );
    return () => unsubscribers.forEach((unsubscribe) => unsubscribe());
  }, [sessionKey]);

  // Legacy links, read once: shown only for a session whose private document
  // does not exist yet (before the bootstrap migrates it). Never written.
  useEffect(() => {
    getZoomLinks()
      .then((links) => setLegacyLinks(links ?? {}))
      .catch((error) => logger.warn('Legacy class links unavailable', { code: error?.code }));
  }, []);

  /** { [slug]: { url, provider, updatedAt } | null } for every known session. */
  const classLinks = useMemo(() => {
    const out = {};
    for (const id of sessionIds) {
      const linkDoc = classLinkDocs[id];
      if (linkDoc?.url) out[id] = linkDoc;
      else if (legacyLinks[id]) {
        out[id] = {
          url: legacyLinks[id],
          provider: legacyLinks[`${id}Provider`] ?? null,
          updatedAt: legacyLinks[`${id}LastUpdated`] ?? null,
          legacy: true,
        };
      } else out[id] = null;
    }
    return out;
  }, [sessionIds, classLinkDocs, legacyLinks]);

  /**
   * Saves a class link through the serverless handler, which re-validates it
   * with the server copy of parseClassLink. The client validates too, for
   * immediate feedback — but that check is advice, not a control. The saved
   * value arrives back through the listener above.
   */
  const updateClassLink = useCallback(async (session, url) => {
    try {
      await setClassLink(session, url);
      const name = sessions.find((s) => s.id === session)?.name ?? session;
      showSuccess(`${name} link updated!`);
      return { success: true };
    } catch (error) {
      logger.error('Update class link failed', error);
      showError(error?.message ?? 'Failed to update link. Please try again.');
      return { success: false };
    }
  }, [sessions, showSuccess, showError]);

  const approveStudents = useCallback(async (session, phones) => {
    try {
      const result = await decideApproval(session, 'approve', phones);
      showSuccess(
        result.approvedCount === 1
          ? 'Student approved — they can join class now.'
          : `${result.approvedCount} students approved.`
      );
      return { success: true };
    } catch (error) {
      logger.error('Approve students failed', error);
      showError(error?.message ?? 'Could not approve. Please try again.');
      return { success: false };
    }
  }, [showSuccess, showError]);

  const rejectStudents = useCallback(async (session, phones, reason) => {
    try {
      const result = await decideApproval(session, 'reject', phones, reason);
      showSuccess(
        result.rejectedCount === 1
          ? 'Rejection sent. The student can correct their details and resubmit.'
          : `${result.rejectedCount} registrations rejected.`
      );
      return { success: true };
    } catch (error) {
      logger.error('Reject students failed', error);
      showError(error?.message ?? 'Could not reject. Please try again.');
      return { success: false };
    }
  }, [showSuccess, showError]);

  /**
   * Deletes through /api/student/remove (Phase 13 / 03 D2), which also deletes
   * the student's private notes — a direct deleteDoc left them behind,
   * orphaned. The fee record is kept, marked deleted.
   */
  const deleteStudent = useCallback(async (session, phoneNumber, studentName) => {
    try {
      await removeStudent(session, phoneNumber);
      trackStudentDelete(session);
      showSuccess(`${studentName} deleted successfully`);
      return { success: true };
    } catch (error) {
      logger.error('Delete student failed', error);
      showError('Failed to delete student. Please try again.');
      return { success: false };
    }
  }, [showSuccess, showError]);

  /**
   * Edits through /api/student/update — Phase 13 / 03 D1.
   *
   * This used to call the open registration create, which the rules refuse for
   * an existing student (every edit failed), and a phone change deleted the
   * record and re-registered it as pending, unblocked, with balance 0. Now only
   * the four editable fields are sent, and a phone change MOVES the record with
   * its notes and fee history. A large move can stop at the server's
   * per-request budget and report `partial`; it is resumed automatically.
   */
  const updateStudent = useCallback(async (session, phoneNumber, studentData, originalPhone, { allowShared = false } = {}) => {
    const changes = {};
    for (const field of ['studentName', 'class', 'subjects', 'receiptMessage']) {
      if (typeof studentData?.[field] === 'string') changes[field] = studentData[field].trim();
    }
    const from = originalPhone ?? phoneNumber;
    const to = String(phoneNumber ?? '').replace(/[\s-]/g, '');

    try {
      let result = await updateStudentRecord(session, from, changes, to, { allowShared });
      for (let attempt = 0; result?.partial && attempt < 5; attempt += 1) {
        result = await updateStudentRecord(session, from, changes, to, { allowShared });
      }
      if (result?.partial) throw new Error('The move is taking longer than usual. Please press Save again to finish it.');
      showSuccess(to !== from ? 'Student updated — notes and fee history moved to the new number.' : 'Student updated successfully');
      return { success: true };
    } catch (error) {
      // 015Fixes / 03: an M-Pesa message another student already used — the
      // edit form says who, and offers "Use it anyway".
      if (error?.code === 'mpesa_used') return { success: false, mpesaUsed: error.message };
      logger.error('Update student failed', error);
      showError(error?.message ?? 'Failed to update student. Please try again.');
      return { success: false };
    }
  }, [showSuccess, showError]);

  /**
   * PDF export — Phase 10 item 8. The document is built in studentsPdf.js.
   *
   * 001Fixes / 06: `view` exports what the search shows instead of the whole
   * session — `{ students, subtitle, allSessions }`. Without it, the export is
   * exactly as before.
   */
  const exportToPDF = useCallback(async (session, view) => {
    const students = view?.students ?? studentsBySession[session] ?? [];

    if (students.length === 0) {
      showError('No students to export');
      return;
    }

    const sessionNames = Object.fromEntries(sessions.map((s) => [s.id, s.name]));
    const sessionName = view?.allSessions ? 'All sessions' : (sessionNames[session] ?? session);
    const doc = await buildStudentsPdf({
      sessionName,
      students,
      subtitle: view?.subtitle ?? '',
      includeSession: Boolean(view?.allSessions),
      sessionNames,
      // 011Fixes / 04: the columns shown in the table (none: today's columns).
      ...(view?.columns ? { columns: view.columns } : {}),
    });
    // 008Fixes / 08: the page is reloading onto a new version.
    if (!doc) return;

    // Download
    const stamp = new Date().toISOString().split('T')[0];
    const scope = view?.allSessions ? 'all-sessions' : session;
    doc.save(`${scope}-students${view?.subtitle ? '-filtered' : ''}-${stamp}.pdf`);

    trackCSVExport(session, students.length);
    showSuccess('PDF exported successfully');
  }, [studentsBySession, sessions, showSuccess, showError]);

  const blockStudent = useCallback(async (session, phoneNumber, studentName, blockReason) => {
    try {
      await blockStudentService(session, phoneNumber, blockReason);
      showSuccess(`${studentName} has been blocked`);
      return { success: true };
    } catch (error) {
      logger.error('Block student failed', error);
      showError('Failed to block student. Please try again.');
      return { success: false };
    }
  }, [showSuccess, showError]);

  const unblockStudent = useCallback(async (session, phoneNumber, studentName) => {
    try {
      await unblockStudentService(session, phoneNumber);
      showSuccess(`${studentName} has been unblocked`);
      return { success: true };
    } catch (error) {
      logger.error('Unblock student failed', error);
      showError('Failed to unblock student. Please try again.');
      return { success: false };
    }
  }, [showSuccess, showError]);

  /**
   * Approve a payment receipt — Phase 06 D4.
   *
   * With fees enabled this routes through /api/fees/approveReceipt, which can
   * also post a `payment` ledger entry linked to the receipt. `amount` is
   * OPTIONAL: approving access without recording money stays possible, because
   * sometimes a teacher just wants to let someone in, and forcing an amount
   * would make them invent one.
   *
   * With fees disabled it falls back to the original direct write, so nothing
   * changes for a Bronze deployment.
   */
  const approveReceipt = useCallback(async (session, phoneNumber, studentName, options = {}) => {
    try {
      if (feesEnabled || oneUseMpesa) {
        // 006Fixes / 06 (owner): `payment` is 'full' or 'partial' (+ amount),
        // chosen in the approve pop-up when the student owes.
        const result = await approveReceiptWithPayment({
          session,
          phone: phoneNumber,
          ...(options.payment ? { payment: options.payment } : {}),
          ...(options.amount ? { amount: options.amount } : {}),
          ...(options.amount && options.method ? { method: options.method } : {}),
          ...(options.reference ? { reference: options.reference } : {}),
          // 015Fixes / 04: "Approve anyway" on a shared M-Pesa message.
          ...(options.allowShared ? { allowShared: true } : {}),
        });

        const kes = (n) => `KES ${Number(n).toLocaleString('en-KE')}`;
        // 013Fixes / 04: on a plan without fee payments the reply carries no money.
        if (result.posted && result.balance > 0) {
          showSuccess(`Receipt approved for ${studentName}. ${kes(result.paid)} recorded; ${kes(result.balance)} still owed.`);
        } else if (result.posted) {
          showSuccess(`Receipt approved for ${studentName}. ${kes(result.paid)} recorded; nothing owed.`);
        } else {
          showSuccess(`Payment receipt approved for ${studentName}`);
        }
        return { success: true, ...result };
      }

      await approveReceiptService(session, phoneNumber);
      showSuccess(`Payment receipt approved for ${studentName}`);
      return { success: true };
    } catch (error) {
      // 015Fixes / 04: the message's code is already used — the dashboard says
      // by whom and offers "Approve anyway".
      if (error?.code === 'mpesa_used') return { success: false, mpesaUsed: error.message };
      logger.error('Approve receipt failed', error);
      showError(error?.message ?? 'Failed to approve receipt. Please try again.');
      return { success: false };
    }
  }, [feesEnabled, oneUseMpesa, showSuccess, showError]);

  const declineReceipt = useCallback(async (session, phoneNumber, studentName) => {
    try {
      await declineReceiptService(session, phoneNumber);
      showSuccess(`Payment receipt declined for ${studentName}`);
      return { success: true };
    } catch (error) {
      logger.error('Decline receipt failed', error);
      showError('Failed to decline receipt. Please try again.');
      return { success: false };
    }
  }, [showSuccess, showError]);

  // 021Fixes / 06: Nova reads what the dashboard already holds, through a
  // getter: no new listener, nothing re-rendered, gone on unmount.
  const novaRoster = useRef(null);
  novaRoster.current = { loading, tabs, sessions, studentsBySession, staffBySession, pendingApprovals };
  useEffect(() => registerRoster(() => novaRoster.current), []);

  return {
    studentsBySession,
    // Every session (active and hidden), in the teacher's order.
    sessions,
    // The sessions that get a tab: active ones, then hidden ones with students.
    tabs,
    pendingApprovals,
    classLinks,
    loading,
    activeTab: currentTab,
    setActiveTab,
    updateClassLink,
    deleteStudent,
    updateStudent,
    exportToPDF,
    blockStudent,
    unblockStudent,
    approveReceipt,
    declineReceipt,
    approveStudents,
    rejectStudents,
    // Summed across every watched session, not just the two original ones.
    totalStudents: Object.values(studentsBySession).reduce((sum, list) => sum + list.length, 0),
    // 007Fixes / 09: staff, per session and in all (Staff tab, Phase 10).
    staffBySession,
    staffCount: Object.values(staffBySession).reduce((sum, list) => sum + list.length, 0),
  };
};
