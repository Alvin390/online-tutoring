import { gmailConfigured, sendGmail } from '../gmail.js';
import { isEnabled } from '../flags.js';
import { getNotificationSettings, formatNairobi, MAX_EMAIL_ATTEMPTS } from '../reports.js';
import { gapDigestEmail, isOpenGap } from './gapDigest.js';

/**
 * Nova's emails from the ten-minute notifications sweep — 021Fixes / 07, 08.
 * One step, one read of nova/state for both:
 *
 *  "Nova unreachable" (07): the chat has failed to reach the AI (timeouts,
 *  errors; not an empty pool, not a cool-down) for over an hour → ONE email
 *  per incident. The chat marks nova/state.aiDownSince on the first failure
 *  and clears it on the next AI answer; aiDownMailed guards repeats.
 *
 *  The daily email of unanswered questions (08): once a day after 07:00
 *  Nairobi (04:00 UTC), yesterday's (UTC) open gaps; none → no email.
 *  nova/state.gapDigestOn = the day it went; a failed send retries on the
 *  next sweep, up to MAX_EMAIL_ATTEMPTS.
 */
export const DOWN_AFTER_MS = 60 * 60 * 1000;
const DIGEST_HOUR_UTC = 4;
const DIGEST_LINES = 30;
const DAY_MS = 86_400_000;
const utcDate = (t) => new Date(t).toISOString().slice(0, 10);
const siteName = () => String(process.env.PUBLIC_BASE_URL ?? '').replace(/^https?:\/\//, '').replace(/\/+$/, '');

export function novaDownEmail({ since, site }) {
  const where = site ? ` on ${site}` : '';
  const subject = `Nova can't reach its AI${where}`;
  const text = [
    `Since ${formatNairobi(since)}, Nova hasn't been able to reach Cloudflare's AI${where}.`,
    '',
    'Teachers still get answers: Nova answers from its written notes until the AI is back. Nothing is lost.',
    '',
    "If it lasts, check Cloudflare's status page and this school's Workers AI binding.",
    'This email is sent once per incident.',
  ].join('\n');
  return { subject, text };
}

async function downAlert(db, ref, state, now, log, result, recipient) {
  const since = typeof state.aiDownSince === 'number' ? state.aiDownSince : null;
  if (!since || state.aiDownMailed === true || now - since < DOWN_AFTER_MS) return;
  // The chat clears the marker on an AI answer, but reads it through a
  // 30-second per-instance cache, so a clear can be missed: an AI answer
  // since the marker means it's back.
  const day = await db.doc(`nova/usage/days/${utcDate(now)}`).get();
  if (day.exists && Number(day.data().lastAiAt) > since) {
    await ref.set({ aiDownSince: null, aiDownMailed: null }, { merge: true });
    return;
  }
  const to = await recipient();
  if (!to) return;
  // Claimed before sending, so two overlapping runs send once.
  await ref.set({ aiDownMailed: true }, { merge: true });
  try {
    await sendGmail({ to, ...novaDownEmail({ since, site: siteName() }) });
    result.novaDownMailed = true;
    log.info('Nova unreachable email sent', { since });
  } catch (err) {
    await ref.set({ aiDownMailed: false }, { merge: true }).catch(() => {});
    log.warn('Nova unreachable email failed', { code: err?.code });
  }
}

async function gapDigest(db, ref, state, now, log, result, recipient) {
  const today = utcDate(now);
  if (new Date(now).getUTCHours() < DIGEST_HOUR_UTC || state.gapDigestOn === today) return;
  const yesterday = utcDate(now - DAY_MS);
  // Claimed first: one email a day even if two sweeps overlap.
  const tries = state.gapDigestTriesOn === today ? Number(state.gapDigestTries) || 0 : 0;
  await ref.set({ gapDigestOn: today, gapDigestTriesOn: today, gapDigestTries: tries + 1 }, { merge: true });
  const snap = await db.collection('nova/gaps/items').where('lastAt', '>=', new Date(Date.parse(`${yesterday}T00:00:00Z`))).orderBy('lastAt', 'desc').limit(100).get();
  const gaps = snap.docs.map((d) => d.data())
    .filter((g) => isOpenGap(g, now) && Number(g.byDay?.[yesterday]) > 0)
    .map((g) => ({ sample: String(g.sample ?? ''), count: Number(g.byDay[yesterday]), tab: g.tab ?? null, plan: g.plan ?? null, reason: g.reason ?? null }))
    .sort((a, b) => b.count - a.count)
    .slice(0, DIGEST_LINES);
  if (!gaps.length) return;
  const to = await recipient();
  if (!to) return;
  try {
    await sendGmail({ to, ...gapDigestEmail({ gaps, site: siteName(), date: yesterday }) });
    result.novaGapDigest = gaps.length;
    log.info('Nova gap digest sent', { gaps: gaps.length });
  } catch (err) {
    // Not claimed after all: the next sweep tries again, a few times.
    if (tries + 1 < MAX_EMAIL_ATTEMPTS) await ref.set({ gapDigestOn: null }, { merge: true }).catch(() => {});
    log.warn('Nova gap digest failed', { code: err?.code, tries: tries + 1 });
  }
}

/** The sweep step. */
export async function sendNovaAlerts(db, now, log, result) {
  if (!(await isEnabled('nova.enabled'))) return;
  if (!gmailConfigured()) return;
  const ref = db.doc('nova/state');
  const snap = await ref.get();
  const state = snap.exists ? snap.data() : {};
  let to;
  const recipient = async () => (to === undefined ? (to = (await getNotificationSettings(db)).reportRecipient ?? null) : to);
  await downAlert(db, ref, state, now, log, result, recipient);
  await gapDigest(db, ref, state, now, log, result, recipient);
}
