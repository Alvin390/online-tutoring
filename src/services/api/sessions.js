import { apiPost } from './client';

/**
 * Session management calls — Phase 05.
 *
 * All go through one endpoint with an `action`, because they share the same
 * authorization and the same audit shape, and because create/delete need
 * server-side logic (slug reservation, recursive delete, student reassignment)
 * that a direct Firestore write cannot express.
 */
export const manageSession = (payload) => apiPost('/api/sessions/manage', payload);

/**
 * Deletes a student AND their notes subcollection.
 *
 * Firestore does not cascade — a plain deleteDoc leaves every private note
 * intact and orphaned, still readable by anyone with the path.
 */
export const removeStudent = (session, phone) =>
  apiPost('/api/student/remove', { session, phone });

/**
 * Edits a student — Phase 13 / 03 D1. `changes` may hold studentName, class,
 * subjects and receiptMessage; `newPhone` moves the whole record (notes and fee
 * ledger included) to a new number. The server may answer `{ partial: true }`
 * when a large move hits the per-request budget; repeating the call resumes it.
 */
export const updateStudentRecord = (session, phone, changes, newPhone, { allowShared = false } = {}) =>
  apiPost('/api/student/update', {
    session,
    phone,
    changes,
    ...(newPhone && newPhone !== phone ? { newPhone } : {}),
    // 015Fixes / 03: "Use it anyway" on an M-Pesa message another student used.
    ...(allowShared ? { allowShared: true } : {}),
  });
