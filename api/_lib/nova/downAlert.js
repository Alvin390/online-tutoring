import { gmailConfigured, sendGmail } from '../gmail.js';
import { isEnabled } from '../flags.js';
import { getNotificationSettings, formatNairobi } from '../reports.js';

/**
 * "Nova unreachable" — 021Fixes / 07. A step of the ten-minute notifications
 * sweep: when the chat has failed to reach the AI (timeouts, errors; not an
 * empty pool, not a cool-down) for over an hour, ONE email per incident to
 * the report recipient. The chat marks nova/state.aiDownSince on the first
 * failure and clears it on the next AI answer; aiDownMailed guards repeats.
 */
export const DOWN_AFTER_MS = 60 * 60 * 1000;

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

export async function sendNovaDownAlert(db, now, log, result) {
  if (!(await isEnabled('nova.enabled'))) return;
  const ref = db.doc('nova/state');
  const snap = await ref.get();
  const state = snap.exists ? snap.data() : {};
  const since = typeof state.aiDownSince === 'number' ? state.aiDownSince : null;
  if (!since || state.aiDownMailed === true || now - since < DOWN_AFTER_MS) return;
  // The chat clears the marker on an AI answer, but reads it through a
  // 30-second per-instance cache, so a clear can be missed: an AI answer
  // since the marker means it's back.
  const day = await db.doc(`nova/usage/days/${new Date(now).toISOString().slice(0, 10)}`).get();
  if (day.exists && Number(day.data().lastAiAt) > since) {
    await ref.set({ aiDownSince: null, aiDownMailed: null }, { merge: true });
    return;
  }
  if (!gmailConfigured()) {
    log.warn('Nova unreachable email skipped: Gmail is not configured');
    return;
  }
  const to = (await getNotificationSettings(db)).reportRecipient;
  if (!to) return;
  // Claimed before sending, so two overlapping runs send once.
  await ref.set({ aiDownMailed: true }, { merge: true });
  try {
    const site = String(process.env.PUBLIC_BASE_URL ?? '').replace(/^https?:\/\//, '').replace(/\/+$/, '');
    await sendGmail({ to, ...novaDownEmail({ since, site }) });
    result.novaDownMailed = true;
    log.info('Nova unreachable email sent', { since });
  } catch (err) {
    await ref.set({ aiDownMailed: false }, { merge: true }).catch(() => {});
    log.warn('Nova unreachable email failed', { code: err?.code });
  }
}
