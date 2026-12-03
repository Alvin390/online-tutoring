import { FieldValue } from './firebaseAdmin.js';
import { mpesaCode } from './duplicates.js';
import { getFlags } from './flags.js';
import { ApiError } from './errors.js';

/**
 * One M-Pesa message, one use — 015Fixes (owner, 2026-11-25 and 2026-12-03).
 *
 * A register of every M-Pesa code the school has seen, so no message is used
 * by two people, or twice by one (registration then fees, two weeks of fees,
 * both sessions: each session is paid separately). The teacher can allow a
 * student to share a code (siblings, one payment for two).
 *
 * `mpesaCodes/{KEY}` (server only; KEY = the code with the letter O read as
 * the digit 0, as the duplicate rule compares codes):
 *   code     the code as first seen
 *   uses     { "<kind>:<session>:<phone>": { kind, session, phone, state, receiptId?, at } }
 *              kind 'reg' (registration message) | 'fee' (a blocked student's receipt)
 *                   | 'stk' (Pay Now); state 'pending' | 'spent' (approved / paid)
 *   holders  ["<session>/<phone>", …] — finds a student's codes (moves)
 *   allowed  { "<session>/<phone>": { by, at } } — the teacher's allowance
 *   shared   true when the code was already shared before the switch
 *
 * The rules below are pure: they take the document (or null) and return the
 * document to write — never changing the one given. Each caller reads the
 * document inside its own transaction and writes it whole in the same commit.
 *
 * Behind `payments.oneUsePerMpesa` (config/flags). Off: callers skip all of it.
 */

export const SWITCH = 'payments.oneUsePerMpesa';

/** Owner, 2026-11-25: never whose. */
export const STUDENT_WORDS = 'This M-Pesa message has already been used. Paste the message for your own payment, or ask your teacher.';

export const useKey = (kind, session, phone) => `${kind}:${session}:${phone}`;
export const holderKey = (session, phone) => `${session}/${phone}`;
export const codeRef = (db, key) => db.doc(`mpesaCodes/${key}`);
export const refusalId = ({ kind, session, phone, key }) => `${kind}_${session}_${phone}_${key}`;
export const refusalRef = (db, id) => db.doc(`mpesaRefusals/${id}`);

/** The code in a message (any letter case) and its register key; null when none. */
export function messageCode(text) {
  const code = mpesaCode(text);
  return code ? { code, key: code.replace(/O/g, '0') } : null;
}

export async function oneUseOn() {
  return (await getFlags())[SWITCH] === true;
}

/** A plain copy to change (the snapshot's own data is never touched). */
function copyOf(doc, code) {
  return {
    ...(doc ?? {}),
    code: doc?.code ?? code,
    uses: Object.fromEntries(Object.entries(doc?.uses ?? {}).map(([k, v]) => [k, { ...v }])),
    holders: [...(doc?.holders ?? [])],
    allowed: { ...(doc?.allowed ?? {}) },
  };
}

const atOf = (use) => use?.at?.toMillis?.() ?? (use?.at instanceof Date ? use.at.getTime() : Number(use?.at) || 0);

/** The earliest other use: who holds the code (shown to the teacher, never the student). */
function firstOf(entries) {
  const [, use] = [...entries].sort((a, b) => atOf(a[1]) - atOf(b[1]))[0];
  return { kind: use.kind, session: use.session, phone: use.phone };
}

function addHolder(doc, h) {
  if (!doc.holders.includes(h)) doc.holders.push(h);
}

/**
 * A student submits a message (registration, resubmit, fee receipt, the
 * teacher's edit). `force` (the teacher's uid) is the teacher's override:
 * it allows this student and puts the use through.
 * @returns {{ ok: true, doc, changed } | { ok: false, heldBy }}
 */
export function claim(doc, { code, kind, session, phone, now, force = null }) {
  const k = useKey(kind, session, phone);
  const h = holderKey(session, phone);
  const mine = doc?.uses?.[k];
  if (mine) {
    // The same registration again (a retry, a resubmit), or a fee receipt
    // re-pasted while still waiting: fine. A fee message already approved is
    // a second use of one payment.
    if (!(kind === 'fee' && mine.state === 'spent')) return { ok: true, doc, changed: false };
    if (!force) return { ok: false, heldBy: { kind, session, phone } };
  }
  const others = Object.entries(doc?.uses ?? {}).filter(([key]) => key !== k);
  if (others.length && !doc.allowed?.[h] && !force) return { ok: false, heldBy: firstOf(others) };

  const next = copyOf(doc, code);
  next.uses[k] = { kind, session, phone, state: 'pending', at: new Date(now) };
  addHolder(next, h);
  if (force) next.allowed[h] = { by: force, at: new Date(now) };
  return { ok: true, doc: next, changed: true };
}

/** Drops this use (a changed message); the holder goes once they have none left. */
export function release(doc, { kind, session, phone }) {
  const k = useKey(kind, session, phone);
  if (!doc?.uses?.[k]) return { doc, changed: false, empty: !doc || Object.keys(doc.uses ?? {}).length === 0 };
  const next = copyOf(doc);
  delete next.uses[k];
  const h = holderKey(session, phone);
  if (!Object.values(next.uses).some((u) => holderKey(u.session, u.phone) === h)) {
    next.holders = next.holders.filter((x) => x !== h);
  }
  return { doc: next, changed: true, empty: Object.keys(next.uses).length === 0 };
}

/**
 * Approval: the use becomes spent. The same receipt approved again is fine
 * (approving twice, a bulk Undo then approving again); a fee message already
 * spent on another receipt is refused. A receipt from before the switch is
 * claimed here.
 */
export function spend(doc, { code, kind, session, phone, receiptId, now, force = null }) {
  const k = useKey(kind, session, phone);
  const mine = doc?.uses?.[k];
  if (mine?.state === 'spent') {
    if (kind !== 'fee' || mine.receiptId === receiptId) return { ok: true, doc, changed: false };
    if (!force) return { ok: false, heldBy: { kind, session, phone } };
  }
  let next = doc;
  if (!mine || mine.state === 'spent') {
    const claimed = claim(mine ? release(doc, { kind, session, phone }).doc : doc, { code, kind, session, phone, now, force });
    if (!claimed.ok) return claimed;
    next = claimed.doc;
  }
  next = copyOf(next, code);
  next.uses[k] = { ...next.uses[k], state: 'spent', receiptId: receiptId ?? null, spentAt: new Date(now) };
  return { ok: true, doc: next, changed: true };
}

/** The teacher allows this student to use the code. */
export function allowFor(doc, { code, session, phone, by, now }) {
  const next = copyOf(doc, code);
  next.allowed[holderKey(session, phone)] = { by, at: new Date(now) };
  return next;
}

/** A student moved to another number (same session): their uses go with them. */
export function moveHolder(doc, { session, from, to }) {
  const next = copyOf(doc);
  const fromH = holderKey(session, from);
  const toH = holderKey(session, to);
  next.uses = Object.fromEntries(Object.entries(next.uses).map(([k, u]) => (
    u.session === session && u.phone === from ? [useKey(u.kind, session, to), { ...u, phone: to }] : [k, u]
  )));
  next.holders = [...new Set(next.holders.map((h) => (h === fromH ? toH : h)))];
  if (next.allowed[fromH]) {
    next.allowed[toH] = next.allowed[fromH];
    delete next.allowed[fromH];
  }
  return next;
}

/**
 * A student moved to another number (same session): every code they hold
 * goes with them, one small transaction per code. Safe to repeat (a resumed
 * move finds nothing left under the old number).
 */
export async function moveCodes(db, { session, from, to }) {
  const fromH = holderKey(session, from);
  const held = await db.collection('mpesaCodes').where('holders', 'array-contains', fromH).get();
  for (const d of held.docs) {
    // eslint-disable-next-line no-await-in-loop
    await db.runTransaction(async (tx) => {
      const doc = await readCode(tx, db, d.id);
      if (!doc?.holders?.includes(fromH)) return;
      writeCode(tx, db, d.id, moveHolder(doc, { session, from, to }));
    });
  }
  return held.size;
}

/**
 * Which use an approval spends: a waiting fee receipt is a fee; the message
 * on the record is the registration's — unless this student's fee use of
 * that code exists (the message is an approved fee receipt, copied there by
 * the approval, so approving again finds the same use).
 */
function approvalKind(doc, data, session, phone) {
  return data.pendingReceipt || doc?.uses?.[useKey('fee', session, phone)] ? 'fee' : 'reg';
}

const refusal = (heldBy) => Object.assign(new Error('mpesa_used'), { refused: true, heldBy });

/**
 * 015Fixes / 04: approval, the final check. The message's use becomes spent
 * in its own small transaction — called BEFORE any payment is recorded, so a
 * refusal leaves the ledger untouched. The same receipt approved again is
 * fine. Held by another student: refused with who holds it (the teacher's
 * words), unless `force` ("Approve anyway", the teacher's uid).
 * @returns {Promise<{ spent: boolean, noCode?: true }>}
 */
export async function spendReceipt(db, { session, phone, data, receiptId, force = null }) {
  const paid = messageCode(data.pendingReceipt || data.receiptMessage);
  if (!paid) return { spent: false, noCode: true };
  try {
    await db.runTransaction(async (tx) => {
      const doc = await readCode(tx, db, paid.key);
      const kind = approvalKind(doc, data, session, phone);
      const r = spend(doc, { code: paid.code, kind, session, phone, receiptId, now: Date.now(), force });
      if (!r.ok) throw refusal(r.heldBy);
      if (r.changed) writeCode(tx, db, paid.key, r.doc);
    });
  } catch (err) {
    if (err?.refused) throw await teacherRefusal(db, err.heldBy);
    throw err;
  }
  return { spent: true };
}

/**
 * The same for a bulk chunk, in ONE transaction (the chunk's code documents
 * in one batchGet). In order: when two students in the chunk share a code
 * the first is spent and the second refused.
 * @param {Array<{ session, phone, data, receiptId }>} items
 * @returns {Promise<Set<number>>} the indexes refused
 */
export async function spendReceipts(db, items) {
  const paid = items.map((item) => messageCode(item.data.pendingReceipt || item.data.receiptMessage));
  const keys = [...new Set(paid.filter(Boolean).map((p) => p.key))];
  if (!keys.length) return new Set();
  return db.runTransaction(async (tx) => {
    const docs = await Promise.all(keys.map((key) => readCode(tx, db, key)));
    const current = new Map(keys.map((key, i) => [key, docs[i]]));
    const changed = new Set();
    const refused = new Set();
    const now = Date.now();
    items.forEach((item, i) => {
      if (!paid[i]) return;
      const { key, code } = paid[i];
      const doc = current.get(key);
      const kind = approvalKind(doc, item.data, item.session, item.phone);
      const r = spend(doc, { code, kind, session: item.session, phone: item.phone, receiptId: item.receiptId, now });
      if (!r.ok) { refused.add(i); return; }
      if (r.changed) { current.set(key, r.doc); changed.add(key); }
    });
    for (const key of changed) writeCode(tx, db, key, current.get(key));
    return refused;
  });
}

/** Reads a code document in the caller's transaction (joins its batchGet). */
export async function readCode(tx, db, key) {
  const snap = await tx.get(codeRef(db, key));
  return snap.exists ? snap.data() : null;
}

/** Writes the whole document in the transaction; an empty one is deleted. */
export function writeCode(tx, db, key, doc) {
  if (!doc || Object.keys(doc.uses ?? {}).length === 0) {
    tx.delete(codeRef(db, key));
    return;
  }
  tx.set(codeRef(db, key), { ...doc, updatedAt: FieldValue.serverTimestamp() });
}

/**
 * Who holds a code, for the TEACHER only: "Amani Wanjiru, Form 3, Evening".
 * (A student is never told.) A record since removed reads "a removed student".
 */
export async function holderWords(db, heldBy) {
  if (!heldBy) return 'another payment';
  const [student, session] = await db.getAll(
    db.doc(`sessions/${heldBy.session}/students/${heldBy.phone}`), db.doc(`sessions/${heldBy.session}`),
  );
  const sessionName = (session.exists && session.data().name) || heldBy.session;
  if (!student.exists) return `a removed student, ${sessionName}`;
  const s = student.data();
  return [s.studentName || 'a student', s.class, sessionName].filter(Boolean).join(', ');
}

/** The refusal the teacher sees: who holds it (they can use it anyway). */
export async function teacherRefusal(db, heldBy) {
  return new ApiError(409, 'mpesa_used', `This M-Pesa message is already used by ${await holderWords(db, heldBy)}.`);
}

/** The refusal a student sees (409, the approved words). */
export function refusedError() {
  return new ApiError(409, 'mpesa_used', STUDENT_WORDS);
}

/**
 * Keeps a refusal, with what the student sent, for the teacher's Refused
 * payments list (Accept puts it through). One document per student, kind and
 * code: a retry updates it. Called after the transaction (a transaction body
 * may run more than once); never throws.
 */
export async function keepRefusal(db, { kind, session, phone, key, code, heldBy, submission = null, log = null }) {
  try {
    const id = refusalId({ kind, session, phone, key });
    await refusalRef(db, id).set({
      kind, session, phone, key, code,
      heldBy: heldBy ?? null,
      submission,
      status: 'open',
      tries: FieldValue.increment(1),
      at: FieldValue.serverTimestamp(),
    }, { merge: true });
    log?.info?.('M-Pesa message refused (already used)', { kind, session });
    return id;
  } catch (err) {
    log?.warn?.('Could not keep an M-Pesa refusal', { kind, session, error: err?.message });
    return null;
  }
}

/**
 * 015Fixes / 06 (ruling 7): a Pay now payment's Safaricom receipt code is
 * recorded as spent for the student (`stk:<session>:<phone>`), after the
 * ledger posting. It never refuses — the money has moved: a code someone
 * else already holds is still recorded (without allowing this student to use
 * it again) and kept under Refused payments, Dismiss only. Idempotent per
 * checkout (a callback delivered twice). Never throws: the payment is posted
 * whatever happens here. Switch off: nothing.
 */
export async function recordStk(db, { session, phone, receipt, checkoutRequestId, log = null }) {
  try {
    if (!(await oneUseOn())) return { recorded: false };
    const paid = messageCode(String(receipt ?? ''));
    if (!paid) return { recorded: false };
    let clash = null;
    await db.runTransaction(async (tx) => {
      clash = null;
      const doc = await readCode(tx, db, paid.key);
      const args = { code: paid.code, kind: 'stk', session, phone, receiptId: checkoutRequestId ?? null, now: Date.now() };
      let out = spend(doc, args);
      if (!out.ok) {
        clash = out.heldBy;
        const h = holderKey(session, phone);
        const hadAllowance = Boolean(doc?.allowed?.[h]);
        out = spend(doc, { ...args, force: 'system:daraja' });
        if (!hadAllowance) delete out.doc.allowed[h];
      }
      if (out.changed) writeCode(tx, db, paid.key, out.doc);
    });
    if (clash) {
      await keepRefusal(db, { kind: 'stk', session, phone, key: paid.key, code: paid.code, heldBy: clash, submission: null, log });
    }
    return { recorded: true, clash: Boolean(clash) };
  } catch (err) {
    log?.warn?.('Could not record the M-Pesa payment code', { session, error: err?.message });
    return { recorded: false };
  }
}
