import { createHash } from 'node:crypto';
import { getAdminAuth, getDb, FieldValue } from './firebaseAdmin.js';
import { setUserClaims, getUserByEmail, revokeUserSessions } from './claims.js';
import { mirrorDisabled } from './logins.js';
import { ApiError } from './errors.js';
import { STATUS, publicProjection, paymentPatch, addCalendarMonth } from './subscription.js';
import { readBillingSettings } from './billingSettings.js';
import { invalidatePlanCache } from './schoolPlan.js';
import { checkPayment, preparePaymentInTx } from './payments.js';
import { NEW_SCHOOL_FLAGS } from './schoolFlags.js';
import { verifyConsoleRequest, TIMESTAMP_HEADER, SIGNATURE_HEADER } from './consoleSignature.js';

/**
 * 016Fixes / 03 — the owner console's writes on a school (owner answers 4, 5,
 * 9): the one-time setup (three logins and the first state) and changing the
 * superadmin and developer logins. Signed with this school's own
 * CONSOLE_SECRET, over the body (api/_lib/consoleSignature.js).
 *
 * Passwords are used once and never stored, logged, audited or returned.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const PLATFORM = 'config/platform';

/** 401 unless the request carries this school's console signature over its body; 404 with no secret. */
export function requireConsoleSignature(req, raw, log) {
  const secret = process.env.CONSOLE_SECRET;
  if (!secret) throw new ApiError(404, 'not_found', 'Not found.');
  const check = verifyConsoleRequest(secret, {
    method: req.method,
    host: req.host ?? req.headers.host ?? '',
    path: String(req.url ?? '').split('?')[0],
    timestamp: req.headers[TIMESTAMP_HEADER],
    signature: req.headers[SIGNATURE_HEADER],
    body: raw ?? Buffer.alloc(0),
  });
  if (!check.ok) {
    log.warn('Console write refused', { reason: check.reason });
    throw new ApiError(401, 'unauthorized', 'Not allowed.');
  }
}

export const maskEmail = (email) => {
  if (!email) return null;
  const [name, domain] = String(email).split('@');
  return `${name.slice(0, 1)}***@${domain ?? ''}`;
};

/** What the setup asked for, without the passwords (a retry is recognised by it). */
export function setupFingerprint(body) {
  const shape = {
    owner: body.owner.email, superadmin: body.superadmin.email, developer: body.developer.email, state: body.state,
  };
  return createHash('sha256').update(JSON.stringify(shape)).digest('hex');
}

/** The login with this email, created or (only during setup) brought to these claims and password. */
async function ensureLogin({ email, password, displayName, role }) {
  const auth = getAdminAuth();
  let user = await getUserByEmail(email);
  if (user) {
    await auth.updateUser(user.uid, { password, disabled: false });
  } else {
    user = await auth.createUser({ email, password, displayName, emailVerified: true });
  }
  await setUserClaims(user.uid, { role, phone: null });
  return user.uid;
}

/** subscription/current for the first state (the same shapes as the superadmin's tools). */
function firstStatePatch(state, now) {
  const base = {
    tier: state.tier, renewalMode: 'manual', nextPeriodStart: null, nextTier: null,
    graceEndsAt: null, paymentFailedAt: null, cancelAtPeriodEnd: false, remindersSent: [],
    currentPeriodStart: new Date(now),
  };
  if (state.kind === 'gift' && !state.until) {
    // As "Gift" (api/billing/manage.js grant): comped; the end is documentation.
    return { ...base, status: STATUS.ACTIVE, grantedBySuperadmin: true, currentPeriodEnd: new Date(now + 365 * DAY_MS) };
  }
  if (state.kind === 'gift') {
    // Until a date: open until then, then the usual reminders and lock (as Unlock until).
    return { ...base, status: STATUS.ACTIVE, grantedBySuperadmin: false, currentPeriodEnd: new Date(state.until), giftUntil: new Date(state.until) };
  }
  if (state.kind === 'trial') {
    const endsAt = new Date(now + state.days * DAY_MS);
    return { ...base, status: STATUS.TRIALING, grantedBySuperadmin: false, trialEndsAt: endsAt, currentPeriodEnd: endsAt };
  }
  // not_started: locked until the owner activates it (as Lock).
  return { ...base, status: STATUS.LOCKED, grantedBySuperadmin: false, lockedBySuperadmin: true, lockedAt: new Date(now), currentPeriodEnd: new Date(now) };
}

/**
 * The one-time setup. Refused (409 already_set_up) once the school has a
 * subscription or a setup record — except the SAME setup again (a retry
 * after a timeout), which answers the same.
 */
export async function runSetup(body, { now = Date.now(), log }) {
  const db = getDb();
  const fingerprint = setupFingerprint(body);
  const platformRef = db.doc(PLATFORM);
  const subRef = db.doc('subscription/current');
  const flagsRef = db.doc('config/flags');
  const [platformSnap, subSnap] = await Promise.all([platformRef.get(), subRef.get()]);
  const done = platformSnap.exists ? platformSnap.data().setup : null;
  if (done) {
    if (done.fingerprint === fingerprint) return { ...done.answer, repeated: true };
    throw new ApiError(409, 'already_set_up', 'This school is already set up.');
  }
  if (subSnap.exists) throw new ApiError(409, 'already_set_up', 'This school is already set up.');
  // A school with a superadmin is set up — unless it is this setup's own
  // (a retry after the logins were made but before the state was written).
  const supers = await db.collection('users').where('role', '==', 'superadmin').limit(5).get();
  if (!supers.empty) {
    const mine = await getUserByEmail(body.superadmin.email);
    if (supers.docs.some((d) => d.id !== mine?.uid)) throw new ApiError(409, 'already_set_up', 'This school is already set up.');
  }

  // The logins first: Auth is outside Firestore; get-or-create makes a retry safe.
  const ownerUid = await ensureLogin({ ...body.owner, displayName: 'School owner', role: 'teacher' });
  const superadminUid = await ensureLogin({ ...body.superadmin, displayName: 'Superadmin', role: 'superadmin' });
  const developerUid = await ensureLogin({ ...body.developer, displayName: 'Developer', role: 'teacher' });
  await Promise.all([mirrorDisabled(db, ownerUid, false), mirrorDisabled(db, developerUid, false)]);

  const state = body.state;
  const payment = state.kind === 'paid' ? checkPayment({ amountKes: state.amountKes, method: state.method, ...(state.code ? { code: state.code } : {}), ...(state.note ? { note: state.note } : {}) }) : null;
  const answer = {
    ok: true,
    owner: { uid: ownerUid, email: body.owner.email },
    superadmin: { uid: superadminUid, email: body.superadmin.email },
    developer: { uid: developerUid, email: body.developer.email },
    state: { kind: state.kind, tier: state.tier },
  };

  // The state, the owner and the setup record together: all or nothing.
  await db.runTransaction(async (tx) => {
    const [p, s, flags] = await Promise.all([tx.get(platformRef), tx.get(subRef), tx.get(flagsRef)]);
    if (p.exists && p.data().setup) throw new ApiError(409, 'already_set_up', 'This school is already set up.');
    if (s.exists) throw new ApiError(409, 'already_set_up', 'This school is already set up.');
    let sub;
    let writePayment = null;
    if (state.kind === 'paid') {
      writePayment = await preparePaymentInTx(tx, db, payment);
      const { window, patch } = paymentPatch(null, { tier: state.tier, now, renewalMode: 'manual' });
      sub = { ...patch, lastPaymentAt: new Date(state.paidAt ?? now), lastPaymentAmountKes: payment.amountKes, lastPaymentMethod: payment.method };
      answer.state.window = { from: window.from, to: window.to };
      if (state.months > 1) {
        // Each month is one calendar month (013Fixes Q6): the end moves on.
        let to = window.to;
        for (let i = 1; i < state.months; i += 1) to = addCalendarMonth(to);
        sub.currentPeriodEnd = new Date(to);
        answer.state.window.to = to;
      }
    } else {
      sub = firstStatePatch(state, now);
    }
    // 017Fixes: the features on; the package decides which the school may use.
    if (!flags.exists) tx.set(flagsRef, { ...NEW_SCHOOL_FLAGS });
    tx.set(subRef, { ...sub, ownerUid, createdBy: 'console', updatedAt: FieldValue.serverTimestamp() });
    if (writePayment) {
      writePayment({ tier: state.tier, periodFrom: new Date(answer.state.window.from), periodTo: new Date(answer.state.window.to), kind: 'payment', source: 'console', actor: 'console' });
    }
    tx.set(platformRef, {
      devLoginEmail: body.developer.email,
      superadminUid,
      developerUid,
      setup: { at: new Date(now), fingerprint, answer },
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
  });

  invalidatePlanCache();
  const after = (await subRef.get()).data();
  await db.doc('subscription/public').set(publicProjection(after, await readBillingSettings(db)) ?? {}, { merge: false });
  log.info('School set up from the console', { state: state.kind, tier: state.tier });
  return answer;
}

/**
 * Changes the superadmin's or developer's login: the email and/or password.
 * The login is the one the setup made (config/platform); else, on a school
 * set up before the console (the pilot), the school's one superadmin (409
 * when there are several) or its developer login (devLoginEmail); else the
 * one with the given email and the right role; else a new one.
 */
export async function setLogin(kind, { email, password }, { log }) {
  const db = getDb();
  const auth = getAdminAuth();
  const role = kind === 'superadmin' ? 'superadmin' : 'teacher';
  const uidField = kind === 'superadmin' ? 'superadminUid' : 'developerUid';
  const platformRef = db.doc(PLATFORM);
  const platform = (await platformRef.get()).data() ?? {};

  let uid = platform[uidField] ?? null;
  let user = uid ? await auth.getUser(uid).catch(() => null) : null;
  if (!user && kind === 'developer' && platform.devLoginEmail) user = await getUserByEmail(platform.devLoginEmail);
  if (!user && kind === 'superadmin') {
    const supers = await db.collection('users').where('role', '==', 'superadmin').limit(3).get();
    if (supers.size > 1) throw new ApiError(409, 'several_superadmins', 'This school has more than one superadmin login; change it in the school instead.');
    if (supers.size === 1) user = await auth.getUser(supers.docs[0].id).catch(() => null);
  }
  if (!user && email) {
    const byEmail = await getUserByEmail(email);
    if (byEmail && (byEmail.customClaims?.role ?? null) === role) user = byEmail;
    else if (byEmail) throw new ApiError(409, 'email_taken', 'Another login already uses that email.');
  }

  const before = user ? { email: user.email ?? null } : null;
  if (!user) {
    if (!email || !password) throw new ApiError(400, 'need_email_and_password', 'There is no such login yet: give an email and a password.');
    user = await auth.createUser({ email, password, displayName: kind === 'superadmin' ? 'Superadmin' : 'Developer', emailVerified: true });
    await setUserClaims(user.uid, { role, phone: null });
    if (kind === 'developer') await mirrorDisabled(db, user.uid, false);
  } else {
    if (email && email !== (user.email ?? '').toLowerCase()) {
      const other = await getUserByEmail(email);
      if (other && other.uid !== user.uid) throw new ApiError(409, 'email_taken', 'Another login already uses that email.');
    }
    const patch = {};
    if (email) patch.email = email;
    if (password) patch.password = password;
    await auth.updateUser(user.uid, patch);
    // A new password signs the old sessions out.
    if (password) await revokeUserSessions(user.uid);
  }
  uid = user.uid;
  const after = (await auth.getUser(uid)).email ?? email ?? null;
  await platformRef.set({
    [uidField]: uid,
    ...(kind === 'developer' ? { devLoginEmail: String(after).toLowerCase() } : {}),
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });
  log.info('Console changed a login', { kind, email: Boolean(email), password: Boolean(password) });
  return { ok: true, kind, uid, email: after, before: before ? { email: before.email } : null };
}
