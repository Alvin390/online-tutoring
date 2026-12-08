import { readRegistry } from './registry.js';
import { schoolsTable } from './table.js';

/**
 * The daily digest email to the owner — 013Fixes / 38c. Every morning (the
 * console's cron, 07:00 Nairobi) the console checks every school and emails
 * the owner the ones that need a look:
 *   ending in 7 days or less, locked or expired, over a usage limit, low on
 *   SMS units (under 10 % of the month's), or can't be reached.
 * Each with what is up, what to do, the plan, the last payment, the contact
 * and links (017Fixes); one school's name and reason are the subject.
 * Nothing to report → no email. No digest address set → no email. Sent to the
 * console's digest address only (KV "settings".digestTo), through the same
 * Gmail sender as the schools (the console's own GMAIL_* secrets).
 */

const SETTINGS = 'settings';
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function readSettings(kv) {
  const s = await kv.get(SETTINGS, 'json');
  return { digestTo: typeof s?.digestTo === 'string' && s.digestTo ? s.digestTo : null };
}

/** '' or null switches the digest off. @returns the saved settings, or throws a 400-coded error. */
export async function saveDigestTo(kv, value) {
  const v = String(value ?? '').trim();
  if (v && (v.length > 200 || !EMAIL.test(v))) throw Object.assign(new Error('Enter a valid email address (or leave it empty to stop the digest).'), { status: 400, code: 'bad_email' });
  const next = { digestTo: v || null };
  await kv.put(SETTINGS, JSON.stringify(next));
  return next;
}

/**
 * Why a school is in the email: [{ short, text, todo }]. `short` goes in the
 * subject, `text` says what is up, `todo` what the owner can do about it.
 */
function reasons(r) {
  if (!r.reachable) {
    return [{ short: "can't be reached", text: `The console can't reach it: ${r.error}.`, todo: 'Open its address below. If it loads, this was probably brief; if not, the school is down.' }];
  }
  const out = [];
  const plan = r.plan && r.plan !== '—' ? r.plan : 'its';
  if (r.statusKey === 'locked' || r.statusKey === 'expired') {
    const word = r.statusKey === 'locked' ? 'Locked' : 'Expired';
    out.push({
      short: r.statusKey,
      text: r.periodEnded ? `${word}: its ${plan} plan ended on ${r.periodEnded} and has not been renewed.` : `${word}.`,
      todo: 'Staff can only open Billing until it pays. If it paid you directly, record the payment in its superadmin.',
    });
  } else if (r.statusKey === 'cancelled') {
    out.push({ short: 'cancelled', text: `Cancelled: it keeps access until ${r.endsOn ?? 'its plan ends'}.`, todo: 'Contact the school if you want to keep it.' });
  } else if (r.daysClass === 'bad') {
    out.push({ short: 'plan ended', text: `Its ${plan} plan has ended${r.endsOn ? ` (${r.endsOn})` : ''}.`, todo: 'It locks within the hour unless it pays.' });
  } else if (r.daysClass === 'warn' && !r.renews) {
    const kind = r.statusKey === 'trialing' ? 'free trial' : 'plan';
    out.push({ short: `ends in ${r.daysLeft}`, text: `Its ${plan} ${kind} ends in ${r.daysLeft}${r.endsOn ? `, on ${r.endsOn}` : ''}.`, todo: 'It locks then unless it pays from its Billing page.' });
  }
  if (r.overLimits?.length) out.push({ short: 'over its limit', text: `Over its plan's limit: ${r.overLimits.join('; ')}.`, todo: 'Nothing is blocked. Suggest a bigger plan, or raise the limit in its superadmin.' });
  if (r.smsClass) out.push({ short: 'low on SMS', text: `Low on SMS: ${r.sms}.`, todo: 'Add units in its superadmin if it needs more before its next month.' });
  return out;
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** What helps the owner act: the plan, the last payment and who to call. */
function facts(r) {
  const contact = [r.contactPerson, r.contactPhone].filter(Boolean).join(', ');
  return [
    r.reachable && `Plan: ${r.plan} (${String(r.status).toLowerCase()})`,
    r.reachable && `Last payment: ${r.lastPayment}`,
    contact && `Contact: ${contact}`,
  ].filter(Boolean);
}

/** The email for these rows, or null when nothing needs a look. */
export function digestFor(rows) {
  const items = rows.filter((r) => r.state !== 'provisioning' && r.state !== 'deleting')
    .map((r) => ({ r, why: reasons(r) })).filter((x) => x.why.length > 0);
  if (items.length === 0) return null;
  const n = items.length;
  const names = items.slice(0, 3).map(({ r }) => r.name).join(', ') + (n > 3 ? ` and ${n - 3} more` : '');
  const subject = n === 1
    ? `${items[0].r.name}: ${items[0].why.map((w) => w.short).join(', ')}`
    : `${n} schools need a look: ${names}`;
  const intro = `Good morning. ${n === 1 ? 'One school needs' : `${n} schools need`} a look today.`;
  const outro = 'This email is automatic; please don’t reply to it.';

  const text = [
    intro, '',
    ...items.flatMap(({ r, why }) => [
      r.name,
      ...why.flatMap((w) => [`- ${w.text}`, `  What to do: ${w.todo}`]),
      ...facts(r),
      `School: ${r.url}`, `Superadmin: ${r.superadminUrl}`, '',
    ]),
    outro,
  ].join('\n');

  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#1d2329;max-width:600px"><p>${esc(intro)}</p>${items.map(({ r, why }) => `
<div style="border:1px solid #d9dee4;border-radius:8px;padding:14px 16px;margin:0 0 14px"><h2 style="font-size:17px;margin:0 0 8px">${esc(r.name)}</h2>${why.map((w) => `
<p style="margin:0 0 10px"><strong style="color:#b42318">${esc(w.text)}</strong><br>${esc(w.todo)}</p>`).join('')}
<p style="margin:0 0 10px;color:#5b6570;font-size:13px">${facts(r).map(esc).join('<br>')}</p>
<a href="${esc(r.superadminUrl)}">Open its superadmin</a> &nbsp; <a href="${esc(r.url)}">Open the school</a></div>`).join('')}
<p style="color:#5b6570;font-size:13px">${esc(outro)}</p></div>`;
  return { subject, text, html, count: n };
}

async function gmailSend(message) {
  const { sendGmail, gmailConfigured } = await import('../../api/_lib/gmail.js');
  if (!gmailConfigured()) throw new Error('Gmail is not set up on the console (GMAIL_* secrets).');
  return sendGmail(message);
}

/** The cron's job. Never throws. */
export async function runDigest(env, { send = gmailSend, fetchImpl, now = Date.now() } = {}) {
  const { digestTo } = await readSettings(env.CONSOLE_KV);
  if (!digestTo) return { sent: false, reason: 'no_recipient' };
  const schools = await readRegistry(env.CONSOLE_KV);
  const rows = await schoolsTable(schools, env, { now, ...(fetchImpl ? { fetchImpl } : {}) });
  const digest = digestFor(rows);
  if (!digest) return { sent: false, reason: 'nothing_to_report' };
  try {
    await send({ to: digestTo, subject: digest.subject, text: digest.text, html: digest.html });
    return { sent: true, schools: digest.count };
  } catch (err) {
    console.error(JSON.stringify({ level: 'error', msg: 'Console digest not sent', error: String(err?.message ?? err).slice(0, 200) }));
    return { sent: false, reason: 'send_failed' };
  }
}
