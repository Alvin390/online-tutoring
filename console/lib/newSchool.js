import { randomBytes } from 'node:crypto';
import { RegistryError } from './registry.js';

/**
 * "New school" — 016Fixes / 12 (owner answers 3–6). Everything is checked
 * HERE before anything is made, with the same rules the school's
 * POST /api/platform/setup applies (api/platform/setup.js), so a typing
 * mistake never surfaces minutes later. The three passwords are checked and
 * dropped: they are sent to the school only once it is up (finishSetup).
 */

export const TIERS = Object.freeze(['bronze', 'silver', 'gold']);
// The school's PAYMENT_METHODS (api/_lib/payments.js; tests/unit/console/newSchool.test.js checks they agree).
export const METHODS = Object.freeze(['mpesa', 'cash', 'bank']);
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
// ot-<slug>-<4> must fit Google's 30 characters; the Worker name is the slug.
export const NEW_SLUG = /^[a-z][a-z0-9-]{1,20}[a-z0-9]$/;
const RESERVED = new Set(['www', 'api', 'admin', 'console', 'app', 'test', 'pilot', 'school', 'schools', 'mail', 'static']);
export const SLUG_HOLD_MS = 30 * 86_400_000;

const bad = (code, message) => new RegistryError(400, code, message);

export function slugFromName(name) {
  return String(name ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 22).replace(/-+$/g, '');
}

/** The address part: format, not reserved, not clashing with the pilot's preview addresses. */
export function checkSlug(raw) {
  const slug = String(raw ?? '').trim().toLowerCase();
  if (!NEW_SLUG.test(slug) || slug.includes('--')) throw bad('bad_slug', 'The address is 3–22 lowercase letters, digits and single hyphens, starting with a letter.');
  if (RESERVED.has(slug)) throw bad('slug_reserved', 'That address is reserved. Pick another.');
  // "<x>-online-tutoring" is a preview address of the pilot; an 8-hex prefix looks like a version preview.
  if (slug.includes('online-tutoring') || /^[0-9a-f]{8}-/.test(slug)) throw bad('slug_reserved', 'That address clashes with the pilot\'s addresses. Pick another.');
  return slug;
}

export function projectIdFor(slug, random = randomBytes(4)) {
  const suffix = [...random].map((b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');
  return `ot-${slug}-${suffix}`;
}

export function checkLogins(raw) {
  const out = {};
  for (const key of ['owner', 'superadmin', 'developer']) {
    const l = raw?.[key] ?? {};
    const email = String(l.email ?? '').trim().toLowerCase();
    const password = typeof l.password === 'string' ? l.password : '';
    const label = key === 'owner' ? 'school owner' : key;
    if (!EMAIL.test(email) || email.length > 320) throw bad('bad_email', `The ${label}'s email does not look right.`);
    if (password.length < 12 || password.length > 256) throw bad('weak_password', `The ${label}'s password needs at least 12 characters.`);
    if (password !== l.passwordAgain) throw bad('password_mismatch', `The ${label}'s two passwords are not the same.`);
    if (password.toLowerCase() === email) throw bad('weak_password', `The ${label}'s password cannot be the email.`);
    out[key] = { email, password };
  }
  if (new Set([out.owner.email, out.superadmin.email, out.developer.email]).size !== 3) throw bad('same_email', 'Use three different emails.');
  return out;
}

/** The first state, exactly as the school's setup accepts it. */
export function checkState(raw, now = Date.now()) {
  const kind = raw?.kind;
  const tier = raw?.tier;
  if (!TIERS.includes(tier)) throw bad('bad_tier', 'Pick a plan.');
  const int = (v) => (typeof v === 'number' ? v : Number(String(v ?? '').trim()));
  if (kind === 'gift') {
    if (raw.until === undefined || raw.until === null || raw.until === '') return { kind, tier };
    const until = typeof raw.until === 'number' ? raw.until : Date.parse(String(raw.until));
    if (!Number.isFinite(until) || until <= now) throw bad('bad_until', 'The gift ends on a date in the future (or leave it empty for forever).');
    return { kind, tier, until: Math.trunc(until) };
  }
  if (kind === 'trial') {
    const days = int(raw.days);
    if (!Number.isInteger(days) || days < 1 || days > 90) throw bad('bad_days', 'A trial is 1–90 days.');
    return { kind, tier, days };
  }
  if (kind === 'paid') {
    const months = int(raw.months); const amountKes = int(raw.amountKes);
    if (!Number.isInteger(months) || months < 1 || months > 12) throw bad('bad_months', 'Paid for 1–12 months.');
    if (!Number.isInteger(amountKes) || amountKes < 1 || amountKes > 10_000_000) throw bad('bad_amount', 'Give the amount paid in whole shillings.');
    if (!METHODS.includes(raw.method)) throw bad('bad_method', 'How was it paid?');
    const out = { kind, tier, months, amountKes, method: raw.method };
    const code = String(raw.code ?? '').trim(); if (code) { if (code.length > 20) throw bad('bad_code', 'The payment code is up to 20 characters.'); out.code = code; }
    const note = String(raw.note ?? '').trim(); if (note) { if (note.length > 300) throw bad('bad_note', 'The note is up to 300 characters.'); out.note = note; }
    if (raw.paidAt !== undefined && raw.paidAt !== null && raw.paidAt !== '') {
      const paidAt = typeof raw.paidAt === 'number' ? raw.paidAt : Date.parse(String(raw.paidAt));
      if (!Number.isFinite(paidAt) || paidAt > now + 86_400_000) throw bad('bad_paid_at', 'The payment date is not right.');
      out.paidAt = Math.trunc(paidAt);
    }
    return out;
  }
  if (kind === 'not_started') return { kind, tier };
  throw bad('bad_state', 'Pick how the school starts: gift, trial, paid or not started.');
}

/** The address is free: not used by a listed school, and not released less than 30 days ago. */
export function checkSlugFree(slug, schools, retired = [], now = Date.now()) {
  if (schools.some((s) => s.slug === slug || s.workerName === slug)) throw new RegistryError(409, 'slug_taken', 'A school already has that address.');
  const r = retired.find((x) => x.slug === slug && now - x.at < SLUG_HOLD_MS);
  if (r) throw new RegistryError(409, 'slug_held', 'That address belonged to a deleted school less than 30 days ago. Pick another.');
  return slug;
}

export const RETIRED_KEY = 'retiredSlugs';
export async function readRetired(kv) {
  const list = await kv.get(RETIRED_KEY, 'json');
  return Array.isArray(list) ? list : [];
}
export async function retireSlug(kv, slug, now = Date.now()) {
  const list = (await readRetired(kv)).filter((x) => now - x.at < SLUG_HOLD_MS && x.slug !== slug);
  await kv.put(RETIRED_KEY, JSON.stringify([{ slug, at: now }, ...list].slice(0, 200)));
}

/** What the owner sees once: links and emails, never a password. */
export function welcomePack(school, logins, state) {
  const plan = `${state.tier[0].toUpperCase()}${state.tier.slice(1)}`;
  const how = state.kind === 'gift' ? (state.until ? `gift until ${new Date(state.until).toISOString().slice(0, 10)}` : 'gift (no end date)')
    : state.kind === 'trial' ? `${state.days}-day trial` : state.kind === 'paid' ? `paid for ${state.months} month${state.months === 1 ? '' : 's'}` : 'not started (locked until activated)';
  return {
    name: school.name,
    link: school.url,
    superadminLink: `${school.url}/superadmin`,
    ownerEmail: logins.owner.email,
    superadminEmail: logins.superadmin.email,
    developerEmail: logins.developer.email,
    plan: `${plan}: ${how}`,
    firstSteps: [
      'Sign in at the school link with the owner email and the password you typed.',
      'Create the sessions (classes and times) under Settings.',
      'Then set up fees, SMS and payments, as the plan allows.',
      'Send the school link to teachers and students.',
    ],
  };
}
