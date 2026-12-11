import { buildIndex } from '@features/dashboard/search/studentSearch';

/**
 * The roster as Nova reads it — 021Fixes / 06. The SAME index records the
 * Students tab searches (studentSearch.buildIndex, cached per snapshot), over
 * the same sessions its "All sessions" view uses (the dashboard's tabs), so
 * a count and "Show them" always agree.
 */
export function rosterRecords(roster) {
  if (!roster) return null;
  const docs = roster.tabs?.length ? roster.tabs : roster.sessions ?? [];
  const from = (bySession, id) => buildIndex(bySession?.[id] ?? [], id).records ?? [];
  const students = docs.flatMap((d) => from(roster.studentsBySession, d.id));
  const staff = docs.flatMap((d) => from(roster.staffBySession, d.id));
  return { students, staff, all: [...students, ...staff] };
}

// The Students tab's status chip for each count (searchState's ?status=).
const CHIP = { owing: 'owes', blocked: 'blocked', scheduled: 'scheduled', duplicates: 'duplicate', rejected: 'rejected' };

/** { n, href, names } for a count status from the server. */
export function countFor(status, roster) {
  const r = rosterRecords(roster);
  if (!r) return null;
  const named = (list) => list.slice(0, 5).map((x) => x.student.studentName ?? x.student.staffName ?? '');
  if (status === 'waiting') {
    // The Approvals badge's own source: it covers every session.
    const list = roster.pendingApprovals ?? [];
    return { n: list.length, href: '/dashboard/approvals', names: list.slice(0, 5).map((s) => s.studentName ?? '') };
  }
  if (status === 'staff') return { n: r.staff.length, href: '/dashboard/staff', names: named(r.staff) };
  if (status === 'all') return { n: r.students.length, href: '/dashboard/students?scope=all', names: [] };
  const chip = CHIP[status];
  if (!chip) return null;
  const list = r.students.filter((x) => x.flags?.[chip]);
  return { n: list.length, href: `/dashboard/students?status=${chip}&scope=all`, names: named(list) };
}
