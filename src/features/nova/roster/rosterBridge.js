/**
 * The dashboard's roster, for Nova — 021Fixes / 06.
 *
 * A getter registry with no React state: the dashboard registers a function
 * that returns what it already holds, and Nova reads it only when a question
 * or a card needs it. No new listener, no re-render, and no student record
 * ever goes anywhere new. Off the dashboard (Billing) nothing is registered.
 */
let source = null;
let opener = null;

/** @returns a function that unregisters it (an effect's cleanup). */
export function registerRoster(getter) {
  source = getter;
  return () => { if (source === getter) source = null; };
}

/** { loading, tabs, sessions, studentsBySession, staffBySession, pendingApprovals } | null */
export function getRoster() {
  try { return source?.() ?? null; } catch { return null; }
}

/** The dashboard's "open this student" (its drawer), when it has one. */
export function registerStudentOpener(fn) {
  opener = fn;
  return () => { if (opener === fn) opener = null; };
}

export const getStudentOpener = () => opener;
