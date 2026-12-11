import { redact } from './redact.js';

/**
 * Layer 2 of Nova's learning — 021Fixes / 08: what Nova couldn't answer,
 * emailed to the report recipient so the notes can grow. Claude writes the
 * new notes from the code; they reach every school with a release.
 *
 * Samples were masked when stored; they are masked again here, so even an
 * older or hand-made record can't put a phone or an M-Pesa code in an email.
 * (Student names never reach the server: the browser sends tokens.)
 */
const STALE_MS = 30 * 86_400_000;

const LABELS = {
  no_match: ['not in the notes', 'Documentation: Claude will add a note'],
  model_unknown: ["the notes didn't cover it", 'Documentation: Claude will add a note'],
  none_of_these: ['"None of these" under the choices', 'Documentation: Claude will add a note'],
  mismatch: ["didn't match the screen", "Doesn't match the screen: Claude will check the note"],
  ai_error: ["Nova couldn't reach its AI", 'Nova or AI problem'],
  forbidden_topic: ['an off-limits topic', 'Off-limits topic (the owner console or superadmin): no action'],
};
const TABS = { students: 'Students', fees: 'Fees', approvals: 'Approvals', messages: 'Messages', calendar: 'Calendar', billing: 'Billing', settings: 'Settings' };
const cap = (s) => (s ? String(s).charAt(0).toUpperCase() + String(s).slice(1) : '');

export const gapLabel = (reason) => (LABELS[reason] ?? ['unanswered', 'Documentation: Claude will add a note'])[1];
const reasonText = (reason) => (LABELS[reason] ?? [String(reason ?? 'unanswered')])[0];

/** Open: not resolved, and seen in the last 30 days (older ones have gone quiet). */
export function isOpenGap(g, now = Date.now()) {
  if (g?.status === 'resolved') return false;
  const last = g?.lastAt == null ? 0 : typeof g.lastAt.toMillis === 'function' ? g.lastAt.toMillis() : g.lastAt instanceof Date ? g.lastAt.getTime() : Number(g.lastAt);
  return now - last <= STALE_MS;
}

/** @param gaps [{ sample, count (that day), tab, plan, reason }] */
export function gapDigestEmail({ gaps, site, date }) {
  const n = gaps.length;
  const subject = `[Nova] ${n} question${n === 1 ? '' : 's'} it couldn't answer yesterday: ${site || 'your school'}`;
  const lines = gaps.flatMap((g) => [
    `- "${redact(g.sample)}"`,
    `  ${g.count} time${g.count === 1 ? '' : 's'} · ${TABS[g.tab] ?? (cap(g.tab) || 'Any page')} · ${cap(g.plan) || 'Any plan'} · ${reasonText(g.reason)}`,
    `  ${gapLabel(g.reason)}`,
  ]);
  const text = [
    `Teachers asked Nova ${n === 1 ? 'one question' : `${n} questions`} on ${date} (UTC) that it couldn't answer:`,
    '',
    ...lines,
    '',
    "To have the notes cover them, open the owner console's Nova section and press \"Copy for Claude\".",
    'Numbers and codes are masked; students are never named.',
  ].join('\n');
  return { subject, text };
}

/** Straight after "Doesn't match my screen" (once per answer per day). */
export function mismatchEmail({ site, noteIds, sample, tab }) {
  const subject = `[Nova] An answer didn't match the screen: ${site || 'your school'}`;
  const text = [
    `A teacher pressed "Doesn't match my screen" on Nova's answer from: ${noteIds.join(', ') || 'no note'}.`,
    '',
    `They asked: "${redact(sample ?? '')}"`,
    `On: ${TABS[tab] ?? (cap(tab) || 'a page')}`,
    '',
    "The note probably describes the screen differently from how it looks now. It's in tomorrow's list too.",
  ].join('\n');
  return { subject, text };
}
