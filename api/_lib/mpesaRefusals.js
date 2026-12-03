import { FieldValue } from './firebaseAdmin.js';
import { ApiError, badRequest, notFound } from './errors.js';
import { getFlags } from './flags.js';
import { matchReasons, retiredMessage } from './duplicates.js';
import { effectiveApprovalStatus, isBlockedNow } from './studentState.js';
import { reserveGivenNumber } from './assignNumber.js';
import { accountRef } from './ledger.js';
import { assertSessionExists } from './sessions.js';
import {
  messageCode, readCode, claim, release, allowFor, writeCode, refusalRef, useKey, holderKey, STUDENT_WORDS,
} from './mpesaRegister.js';

/**
 * Refused payments — 015Fixes / 05 (owner, 2026-12-03: "they get refused but
 * the teacher can override and accept"; Accept = saved, no retry).
 *
 * A refusal (`mpesaRefusals/{id}`, kept by registration, resubmit and the fee
 * receipt) holds what the student sent. Accept puts it through, in ONE
 * transaction, exactly as if it had never been refused — the code allowed
 * for this student and claimed:
 *   - register: the student record, as registration makes it (pending
 *     approval; with admission numbers on and a confirmed phone, a number);
 *   - resubmit: applied while the registration is still rejected;
 *   - fee: the pending receipt (Receipt to review).
 * When it can no longer go through it says why, and the refusal stays open.
 * Dismiss closes it; the student trying again opens it again.
 */

const LIST_DAYS = 30;
const LIST_MAX = 50;
const studentRef = (db, session, phone) => db.doc(`sessions/${session}/students/${phone}`);
const millis = (t) => t?.toMillis?.() ?? (t instanceof Date ? t.getTime() : null);

const cannot = (message) => new ApiError(409, 'cannot_accept', message);

/** Open refusals, newest first, with names and who holds each code (staff only). */
export async function listRefusals(db, { nowMs = Date.now() } = {}) {
  const snap = await db.collection('mpesaRefusals').where('status', '==', 'open').get();
  const since = nowMs - LIST_DAYS * 86_400_000;
  const rows = snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((r) => (millis(r.at) ?? nowMs) >= since)
    .sort((a, b) => (millis(b.at) ?? 0) - (millis(a.at) ?? 0))
    .slice(0, LIST_MAX);
  if (!rows.length) return [];

  // One read for every student and session named (the refused and the holders).
  const people = new Map();
  const sessions = new Set();
  for (const r of rows) {
    people.set(holderKey(r.session, r.phone), [r.session, r.phone]);
    sessions.add(r.session);
    if (r.heldBy) {
      people.set(holderKey(r.heldBy.session, r.heldBy.phone), [r.heldBy.session, r.heldBy.phone]);
      sessions.add(r.heldBy.session);
    }
  }
  const personKeys = [...people.keys()];
  const sessionIds = [...sessions];
  const snaps = await db.getAll(
    ...personKeys.map((k) => studentRef(db, ...people.get(k))),
    ...sessionIds.map((s) => db.doc(`sessions/${s}`)),
  );
  const record = new Map(personKeys.map((k, i) => [k, snaps[i].exists ? snaps[i].data() : null]));
  const sessionName = new Map(sessionIds.map((s, i) => {
    const doc = snaps[personKeys.length + i];
    return [s, (doc.exists && doc.data().name) || s];
  }));

  return rows.map((r) => {
    const mine = record.get(holderKey(r.session, r.phone));
    const sub = r.submission ?? {};
    const held = r.heldBy ? record.get(holderKey(r.heldBy.session, r.heldBy.phone)) : null;
    const heldBy = !r.heldBy ? null
      : held ? [held.studentName || 'a student', held.class, sessionName.get(r.heldBy.session)].filter(Boolean).join(', ')
        : `a removed student, ${sessionName.get(r.heldBy.session)}`;
    return {
      id: r.id,
      kind: r.kind,
      action: sub.action ?? r.kind,
      session: r.session,
      sessionName: sessionName.get(r.session),
      phone: r.phone,
      name: sub.studentName || mine?.studentName || null,
      class: sub.class || mine?.class || null,
      code: r.code,
      message: sub.receiptMessage ?? null,
      heldBy,
      heldBySelf: Boolean(r.heldBy && r.heldBy.session === r.session && r.heldBy.phone === r.phone),
      canAccept: r.kind !== 'stk' && Boolean(r.submission),
      tries: r.tries ?? 1,
      at: millis(r.at),
    };
  });
}

/** Dismiss: the row goes; the student stays refused. */
export async function dismissRefusal(db, { id, user }) {
  const ref = refusalRef(db, id);
  const snap = await ref.get();
  if (!snap.exists) throw notFound('That refusal is no longer listed.');
  await ref.set({ status: 'dismissed', dismissedBy: user.uid, dismissedAt: FieldValue.serverTimestamp() }, { merge: true });
  const { session, phone } = snap.data();
  return { session, phone };
}

/**
 * Accept: the code allowed for this student and the submission put through.
 * @returns {{ session, phone, action, given: { digits } | null }}
 */
export async function acceptRefusal(db, { id, user }) {
  const ref = refusalRef(db, id);
  const first = await ref.get();
  if (!first.exists) throw notFound('That refusal is no longer listed.');
  const r = first.data();
  if (r.kind === 'stk' || !r.submission) throw badRequest('This one has nothing to accept: dismiss it.', 'nothing_to_accept');
  const sub = r.submission;
  const { session, phone } = r;
  const action = sub.action;

  // Registration only: the switches, and the same-class duplicate rule (the
  // same student — a name match in the class, whatever else matches — is
  // held for the teacher as at registration; 'payment' alone, two different
  // students sharing the payment just accepted, is not held again).
  let numbersOn = false;
  let original = null;
  if (action === 'register') {
    // As registration: the session still open to students (legacy slugs count).
    await assertSessionExists(db, session, { requireActive: true })
      .catch(() => { throw cannot('That class is no longer open. Nothing to accept: dismiss this.'); });
    numbersOn = (await getFlags())['checkin.admissionNumbers'] === true;
    const sameClass = await db.collection(`sessions/${session}/students`).where('class', '==', sub.class).get();
    const candidate = { parentPhone: phone, studentName: sub.studentName, class: sub.class, receiptMessage: sub.receiptMessage };
    original = sameClass.docs
      .filter((d) => d.id !== phone)
      .map((d) => ({ ...d.data(), parentPhone: d.data().parentPhone ?? d.id }))
      .find((other) => matchReasons(candidate, other).some((reason) => reason !== 'payment')) ?? null;
  }

  const paid = messageCode(sub.receiptMessage);
  const kind = action === 'fee' ? 'fee' : 'reg';
  const sRef = studentRef(db, session, phone);
  const name = sub.studentName || 'This student';

  const result = await db.runTransaction(async (tx) => {
    const isReg = action === 'register';
    const [refSnap, studentSnap, codeDoc, retiredSnap] = await Promise.all([
      tx.get(ref), tx.get(sRef), paid ? readCode(tx, db, paid.key) : null,
      isReg ? tx.get(db.doc(`sessions/${session}/retiredNumbers/${phone}`)) : null,
    ]);
    if (!refSnap.exists || refSnap.data().status !== 'open') throw cannot('This refusal was already dealt with.');
    const data = studentSnap.exists ? studentSnap.data() : null;
    const who = data?.studentName || name;

    // The message this replaces (resubmit: the registration's; fee: the one waiting).
    let old = null;
    if (action === 'resubmit') old = messageCode(data?.receiptMessage);
    if (action === 'fee') old = data?.pendingReceipt ? messageCode(data.pendingReceipt) : null;
    const oldDoc = old && old.key !== paid?.key ? await readCode(tx, db, old.key) : null;

    if (isReg && data) throw cannot(`${who} has registered since, with another message. Nothing to accept: dismiss this.`);
    // As registration checks first: the number not retired since.
    if (isReg && retiredSnap.exists) {
      const retired = retiredSnap.data();
      throw cannot(retiredMessage(retired.reason, retired.keptSuffix));
    }
    if (action === 'resubmit' && (!data || effectiveApprovalStatus(data) !== 'rejected')) {
      throw cannot(`${who}'s registration is no longer waiting to be resubmitted. Nothing to accept: dismiss this.`);
    }
    if (action === 'fee' && !data) throw cannot(`${who} is no longer registered. Nothing to accept: dismiss this.`);
    // As the receipt form: only a blocked student has a receipt to review.
    if (action === 'fee' && !isBlockedNow(data)) throw cannot(`${who} is no longer blocked. Nothing to accept: dismiss this.`);

    const now = Date.now();
    let codeAfter = null;
    if (paid) {
      const allowed = allowFor(codeDoc, { code: paid.code, session, phone, by: user.uid, now });
      const claimed = claim(allowed, { code: paid.code, kind, session, phone, now, force: user.uid });
      codeAfter = claimed.doc;
    }
    const stillWaiting = action !== 'fee' || oldDoc?.uses?.[useKey('fee', session, phone)]?.state === 'pending';
    const released = oldDoc && stillWaiting ? release(oldDoc, { kind, session, phone }) : null;

    let given = null;
    if (action === 'register') {
      const record = {
        studentName: sub.studentName,
        parentPhone: phone,
        class: sub.class,
        subjects: sub.subjects,
        receiptMessage: sub.receiptMessage,
        registeredAt: FieldValue.serverTimestamp(),
        session,
        blocked: false,
        approvalStatus: 'pending',
        receiptStatus: 'pending',
        feeBalance: 0,
        mpesaAcceptedBy: user.uid,
        ...(original ? { duplicateHold: true, duplicateOf: original.parentPhone } : {}),
      };
      if (numbersOn && sub.phoneVerified) {
        const digits = await reserveGivenNumber(tx, db, { session, phone, kind: 'student' });
        given = { digits };
        tx.create(sRef, {
          ...record, phoneVerifiedAt: FieldValue.serverTimestamp(), admissionNumber: digits, numberGivenAt: FieldValue.serverTimestamp(),
        });
      } else {
        tx.create(sRef, record);
      }
    } else if (action === 'resubmit') {
      tx.set(sRef, {
        studentName: sub.studentName, class: sub.class, subjects: sub.subjects, receiptMessage: sub.receiptMessage,
        approvalStatus: 'pending', rejectionReason: null, resubmittedAt: FieldValue.serverTimestamp(), mpesaAcceptedBy: user.uid,
      }, { merge: true });
    } else {
      tx.set(sRef, {
        pendingReceipt: sub.receiptMessage, receiptStatus: 'pending', receiptSubmittedAt: FieldValue.serverTimestamp(), mpesaAcceptedBy: user.uid,
      }, { merge: true });
    }
    if (codeAfter) writeCode(tx, db, paid.key, codeAfter);
    if (released?.changed) writeCode(tx, db, old.key, released.doc);
    tx.set(ref, { status: 'accepted', acceptedBy: user.uid, acceptedAt: FieldValue.serverTimestamp() }, { merge: true });
    return { given };
  });

  // As at registration: a number registering again after being deleted owns
  // its (closed) fee account once more.
  if (action === 'register') {
    const account = accountRef(db, session, phone);
    const accountSnap = await account.get();
    if (accountSnap.exists && accountSnap.data().studentDeletedAt) {
      await account.set({
        session, studentDeletedAt: FieldValue.delete(), studentDeletedBy: FieldValue.delete(), status: FieldValue.delete(),
      }, { merge: true });
    }
  }
  return { session, phone, action, given: result.given };
}

/**
 * "Keep both" on a duplicate pair (015Fixes / 05): when the two records'
 * messages carry the same code, it is allowed for both (each keeps its use).
 */
export async function allowSharedPair(db, { session, a, b, user }) {
  const [snapA, snapB] = await db.getAll(studentRef(db, session, a), studentRef(db, session, b));
  if (!snapA.exists || !snapB.exists) return { allowed: false };
  const codeA = messageCode(snapA.data().receiptMessage);
  const codeB = messageCode(snapB.data().receiptMessage);
  if (!codeA || !codeB || codeA.key !== codeB.key) return { allowed: false };
  await db.runTransaction(async (tx) => {
    let doc = await readCode(tx, db, codeA.key);
    const now = Date.now();
    for (const phone of [a, b]) {
      doc = allowFor(doc, { code: codeA.code, session, phone, by: user.uid, now });
      const claimed = claim(doc, { code: codeA.code, kind: 'reg', session, phone, now, force: user.uid });
      doc = claimed.doc;
    }
    writeCode(tx, db, codeA.key, doc);
  });
  return { allowed: true };
}

/**
 * Shared before — 015Fixes / 07 (rule 11). Codes already shared when the
 * register was backfilled start allowed for every holder; the teacher
 * reviews each student: Keep (stays allowed), or Refuse (a registration
 * goes back to rejected with the student words, no strike, and they
 * resubmit their own payment message). Refuse is for a registration's
 * message only; a fee receipt or a Pay now payment is Keep only.
 */
export async function listShared(db) {
  const snap = await db.collection('mpesaCodes').where('shared', '==', true).get();
  const codes = snap.docs
    .map((d) => ({ key: d.id, ...d.data() }))
    .map((c) => ({ ...c, open: (c.holders ?? []).filter((h) => !c.reviewed?.[h]) }))
    .filter((c) => (c.holders ?? []).length >= 2 && c.open.length > 0);
  if (!codes.length) return [];

  const people = [...new Set(codes.flatMap((c) => c.holders))];
  const sessionIds = [...new Set(people.map((h) => h.split('/')[0]))];
  const snaps = await db.getAll(
    ...people.map((h) => db.doc(`sessions/${h.split('/')[0]}/students/${h.split('/').slice(1).join('/')}`)),
    ...sessionIds.map((s) => db.doc(`sessions/${s}`)),
  );
  const record = new Map(people.map((h, i) => [h, snaps[i].exists ? snaps[i].data() : null]));
  const sessionName = new Map(sessionIds.map((s, i) => {
    const doc = snaps[people.length + i];
    return [s, (doc.exists && doc.data().name) || s];
  }));

  return codes
    .map((c) => ({
      key: c.key,
      code: c.code,
      students: c.holders.map((h) => {
        const [session, ...rest] = h.split('/');
        const phone = rest.join('/');
        const data = record.get(h);
        const kinds = [...new Set(Object.values(c.uses ?? {}).filter((u) => u.session === session && u.phone === phone).map((u) => u.kind))];
        return {
          session,
          sessionName: sessionName.get(session),
          phone,
          name: data?.studentName ?? null,
          class: data?.class ?? null,
          registeredAt: millis(data?.registeredAt),
          removed: !data,
          kinds,
          reviewed: c.reviewed?.[h]?.decision ?? null,
          canRefuse: Boolean(data) && kinds.includes('reg'),
        };
      }),
    }))
    .sort((a, b) => a.code.localeCompare(b.code));
}

const sharedHolder = (doc, session, phone) => {
  const h = holderKey(session, phone);
  if (!doc || !doc.shared || !(doc.holders ?? []).includes(h)) throw notFound('That student no longer shares this M-Pesa message.');
  return h;
};

/** Keep: reviewed, stays allowed. */
export async function keepShared(db, { key, session, phone, user }) {
  await db.runTransaction(async (tx) => {
    const doc = await readCode(tx, db, key);
    const h = sharedHolder(doc, session, phone);
    writeCode(tx, db, key, { ...doc, reviewed: { ...(doc.reviewed ?? {}), [h]: { decision: 'keep', by: user.uid, at: new Date() } } });
  });
  return { session, phone };
}

/**
 * Refuse: the registration's use and allowance go, and the registration is
 * sent back to rejected with the student words — no strike (the rejection
 * count and the resubmit block are untouched).
 */
export async function refuseShared(db, { key, session, phone, user }) {
  const sRef = studentRef(db, session, phone);
  await db.runTransaction(async (tx) => {
    const [doc, snap] = await Promise.all([readCode(tx, db, key), tx.get(sRef)]);
    const h = sharedHolder(doc, session, phone);
    if (!snap.exists) throw cannot('That student is no longer registered. Nothing to refuse.');
    if (!doc.uses?.[useKey('reg', session, phone)]) {
      throw cannot('Only a registration’s message can be refused here. Keep this one, or decline the receipt.');
    }
    const released = release(doc, { kind: 'reg', session, phone });
    const next = { ...released.doc };
    next.allowed = { ...(next.allowed ?? {}) };
    delete next.allowed[h];
    next.reviewed = { ...(next.reviewed ?? {}), [h]: { decision: 'refuse', by: user.uid, at: new Date() } };
    tx.set(sRef, {
      approvalStatus: 'rejected',
      rejectionReason: STUDENT_WORDS,
      rejectedAt: FieldValue.serverTimestamp(),
      rejectedBy: user.uid,
      mpesaRefusedShared: key,
    }, { merge: true });
    writeCode(tx, db, key, next);
  });
  return { session, phone };
}
