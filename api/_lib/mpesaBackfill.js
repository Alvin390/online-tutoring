import { FieldValue } from './firebaseAdmin.js';
import { messageCode, useKey, holderKey } from './mpesaRegister.js';
import { effectiveApprovalStatus } from './studentState.js';
import { LEGACY_SLUGS } from './sessions.js';

/**
 * 015Fixes / 07 — the M-Pesa register backfilled from what is already there
 * (rulings 5 and 11). Works with the app's Firestore (tests) and with
 * firebase-admin (the one-off script): both are read the same way, and the
 * write takes the caller's serverTimestamp.
 *
 * Uses, each dated when it happened (the earliest use names the holder):
 *   - a record's `receiptMessage`: a registration use, spent once approved —
 *     unless one of the record's ledger payments carries the same code (an
 *     approved fee receipt is copied into `receiptMessage`): then it is ONE
 *     fee use, spent;
 *   - a waiting `pendingReceipt`: a fee use, pending;
 *   - any other ledger payment whose reference is an M-Pesa code: a fee use,
 *     spent (Pay now postings, `mpesa_*`, are counted from the transaction);
 *   - a successful Pay now transaction with a receipt: an stk use, spent.
 * A code held by two or more students is `shared`: every holder allowed
 * (rule 11), listed for the teacher under Shared before.
 */

const BACKFILL = 'backfill';
const asDate = (t, fallback) => t?.toDate?.() ?? (t instanceof Date ? t : null) ?? fallback;

/** Reads everything and plans each code's document. Nothing is written. */
export async function planBackfill(db, { now = new Date() } = {}) {
  const counts = {
    sessions: 0, records: 0, staff: 0, staffWithCode: 0, noCode: 0,
    reg: 0, regSpent: 0, feePending: 0, feeSpent: 0, stk: 0,
    ledgerPayments: 0, ledgerWithCode: 0, ledgerUnresolved: 0,
    codes: 0, shared: 0, sharedHolders: 0, sharedSamePhoneBothSessions: 0, sharedDifferentPhones: 0, sharedInvolvesStaff: 0,
  };
  const codes = new Map(); // key -> planned doc
  const staff = new Set();
  const add = (paid, use, at) => {
    if (!codes.has(paid.key)) codes.set(paid.key, { code: paid.code, uses: {}, holders: [], allowed: {}, shared: false });
    const doc = codes.get(paid.key);
    const k = useKey(use.kind, use.session, use.phone);
    if (doc.uses[k]) return false;
    doc.uses[k] = { ...use, at };
    const h = holderKey(use.session, use.phone);
    if (!doc.holders.includes(h)) doc.holders.push(h);
    return true;
  };

  // Sessions: every document, and the two legacy names (they may have none).
  const sessionSnap = await db.collection('sessions').get();
  const sessionIds = [...new Set([...sessionSnap.docs.map((d) => d.id), ...LEGACY_SLUGS])];
  const records = new Map(); // "session/phone" -> data
  const phoneSessions = new Map(); // phone -> [session]
  for (const session of sessionIds) {
    const snap = await db.collection(`sessions/${session}/students`).get();
    if (snap.docs.length) counts.sessions += 1;
    for (const d of snap.docs) {
      records.set(holderKey(session, d.id), d.data());
      phoneSessions.set(d.id, [...(phoneSessions.get(d.id) ?? []), session]);
    }
  }

  // Ledger payments with an M-Pesa code, per registration.
  const ledgerOf = new Map(); // "session/phone" -> [{ paid, entryId, at }]
  const accounts = await db.collection('fees/accounts/items').get();
  for (const a of accounts.docs) {
    const acc = a.data();
    // Per-registration accounts carry session and phone; a legacy per-phone
    // account is placed when the phone is registered in one session only.
    const phone = acc.phone ?? (a.id.includes('__') ? a.id.split('__')[1] : a.id);
    const session = acc.session ?? (a.id.includes('__') ? a.id.split('__')[0] : (phoneSessions.get(phone)?.length === 1 ? phoneSessions.get(phone)[0] : null));
    const led = await a.ref.collection('ledger').where('type', '==', 'payment').get();
    for (const e of led.docs) {
      counts.ledgerPayments += 1;
      const entry = e.data();
      if (e.id.startsWith('mpesa_')) continue; // Pay now: counted from its transaction
      const paid = typeof entry.reference === 'string' ? messageCode(entry.reference) : null;
      if (!paid) continue;
      counts.ledgerWithCode += 1;
      if (!session || !phone) { counts.ledgerUnresolved += 1; continue; }
      const h = holderKey(session, phone);
      ledgerOf.set(h, [...(ledgerOf.get(h) ?? []), { paid, entryId: e.id, at: asDate(entry.occurredAt ?? entry.createdAt, now) }]);
    }
  }

  for (const [h, v] of records) {
    counts.records += 1;
    const [session, ...rest] = h.split('/');
    const phone = rest.join('/');
    const isStaff = v.staff === true;
    if (isStaff) { counts.staff += 1; staff.add(h); }
    const ledger = ledgerOf.get(h) ?? [];
    const reg = messageCode(v.receiptMessage);
    let withCode = false;
    if (reg) {
      withCode = true;
      const paidAs = ledger.find((l) => l.paid.key === reg.key);
      if (paidAs) {
        if (add(reg, { kind: 'fee', session, phone, state: 'spent', receiptId: `${BACKFILL}:${paidAs.entryId}`, spentAt: paidAs.at }, asDate(v.registeredAt, paidAs.at))) counts.feeSpent += 1;
      } else {
        const spent = effectiveApprovalStatus(v) === 'approved';
        if (add(reg, { kind: 'reg', session, phone, state: spent ? 'spent' : 'pending' }, asDate(v.registeredAt, now))) {
          counts.reg += 1;
          if (spent) counts.regSpent += 1;
        }
      }
    } else if (typeof v.receiptMessage === 'string' && v.receiptMessage.trim()) {
      counts.noCode += 1;
    }
    const waiting = v.receiptStatus === 'pending' ? messageCode(v.pendingReceipt) : null;
    if (waiting) {
      withCode = true;
      if (add(waiting, { kind: 'fee', session, phone, state: 'pending' }, asDate(v.receiptSubmittedAt, now))) counts.feePending += 1;
    }
    for (const l of ledger) {
      if (reg && l.paid.key === reg.key) continue;
      withCode = true;
      if (add(l.paid, { kind: 'fee', session, phone, state: 'spent', receiptId: `${BACKFILL}:${l.entryId}`, spentAt: l.at }, l.at)) counts.feeSpent += 1;
    }
    if (isStaff && withCode) counts.staffWithCode += 1;
  }
  // Ledger payments for registrations since removed still used their code.
  for (const [h, ledger] of ledgerOf) {
    if (records.has(h)) continue;
    const [session, ...rest] = h.split('/');
    for (const l of ledger) {
      if (add(l.paid, { kind: 'fee', session, phone: rest.join('/'), state: 'spent', receiptId: `${BACKFILL}:${l.entryId}`, spentAt: l.at }, l.at)) counts.feeSpent += 1;
    }
  }

  // Pay now: a successful transaction with its Safaricom receipt.
  const txs = await db.collection('mpesa/transactions/items').get();
  for (const t of txs.docs) {
    const tx = t.data();
    const paid = tx.status === 'success' && tx.mpesaReceipt ? messageCode(String(tx.mpesaReceipt)) : null;
    if (!paid || !tx.session || !tx.phone) continue;
    const at = asDate(tx.completedAt ?? tx.initiatedAt, now);
    if (add(paid, { kind: 'stk', session: tx.session, phone: tx.phone, state: 'spent', receiptId: t.id, spentAt: at }, at)) counts.stk += 1;
  }

  // Rule 11: a code held by two or more students starts allowed for all.
  for (const doc of codes.values()) {
    if (doc.holders.length < 2) continue;
    doc.shared = true;
    for (const h of doc.holders) doc.allowed[h] = { by: BACKFILL, at: now };
    counts.shared += 1;
    counts.sharedHolders += doc.holders.length;
    const phones = new Set(doc.holders.map((h) => h.split('/').slice(1).join('/')));
    if (phones.size === 1) counts.sharedSamePhoneBothSessions += 1;
    else counts.sharedDifferentPhones += 1;
    if (doc.holders.some((h) => staff.has(h))) counts.sharedInvolvesStaff += 1;
  }
  counts.codes = codes.size;
  return { codes, counts };
}

/**
 * The planned document merged over what is stored (a rerun, or claims made
 * since the switch went on): stored uses win (a spent use never goes back to
 * pending), holders and allowances are added, review marks kept.
 */
export function mergeCode(stored, planned) {
  if (!stored) return planned;
  const uses = { ...planned.uses, ...(stored.uses ?? {}) };
  const holders = [...new Set([...(stored.holders ?? []), ...planned.holders])];
  const shared = stored.shared === true || planned.shared === true || holders.length >= 2;
  const allowed = { ...(stored.allowed ?? {}) };
  if (shared) {
    for (const h of planned.holders) if (!allowed[h] && planned.allowed[h]) allowed[h] = planned.allowed[h];
  }
  return { ...stored, code: stored.code ?? planned.code, uses, holders, allowed, shared };
}

const sameUses = (a, b) => JSON.stringify(Object.keys(a ?? {}).sort()) === JSON.stringify(Object.keys(b ?? {}).sort());

/**
 * Writes the plan, one small transaction per code (idempotent: an unchanged
 * code is not written). `serverTimestamp` is the caller's (the app's or
 * firebase-admin's).
 * @returns {{ written: number, unchanged: number }}
 */
export async function applyBackfill(db, codes, { serverTimestamp = () => FieldValue.serverTimestamp() } = {}) {
  let written = 0;
  let unchanged = 0;
  for (const [key, planned] of codes) {
    const ref = db.doc(`mpesaCodes/${key}`);
    const did = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const stored = snap.exists ? snap.data() : null;
      const next = mergeCode(stored, planned);
      if (stored && sameUses(stored.uses, next.uses) && stored.holders?.length === next.holders.length
        && Boolean(stored.shared) === next.shared && Object.keys(stored.allowed ?? {}).length === Object.keys(next.allowed).length) {
        return false;
      }
      tx.set(ref, { ...next, backfilledAt: serverTimestamp(), updatedAt: serverTimestamp() });
      return true;
    });
    if (did) written += 1;
    else unchanged += 1;
  }
  return { written, unchanged };
}
