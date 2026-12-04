import { randomUUID } from 'node:crypto';
import { createLogger } from '../_lib/log.js';
import { getDb, FieldValue } from '../_lib/firebaseAdmin.js';
import { safeCompare } from '../_lib/crypto.js';
import { isEnabled } from '../_lib/flags.js';
import { accountRef, closeDeletedStudentAccount, isSessionAccountId } from '../_lib/ledger.js';
import { DEFAULT_FEE_CONFIG } from '../fees/config.js';
import { runInvoiceGeneration } from '../fees/generateInvoices.js';
import { tryWriteAudit } from '../_lib/audit.js';
import { purgeDeletedNotes } from '../_lib/notesPurge.js';
import { suspendedState } from '../_lib/runtimeModes.js';
import { schoolPlan } from '../_lib/schoolPlan.js';

/**
 * Nightly fee sweep — Phase 06 D8.
 *
 * Two jobs:
 *   1. Flag students past their due date as overdue.
 *   2. On the billing day, run invoice generation.
 *
 * DEFAULT BEHAVIOUR IS FLAG, NOT BLOCK (Q52). The teacher gets an "Overdue (N)"
 * panel with a bulk-block action that names every student and amount before
 * confirming. Automatically locking children out of a class over a date
 * calculation, with nobody having looked at it, is not something to inherit by
 * default.
 *
 * `autoBlockOnOverdue` is opt-in per teacher, and turning it on shows a warning
 * that students will be locked out without review.
 */

function authorized(req) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;

  const header = req.headers.authorization ?? '';
  const bearer = header.startsWith('Bearer ') ? header.slice(7) : null;
  const explicit = req.headers['x-cron-secret'];

  return (
    (bearer != null && safeCompare(bearer, secret))
    || (typeof explicit === 'string' && safeCompare(explicit, secret))
  );
}

export default async function handler(req, res) {
  const requestId = randomUUID();
  const log = createLogger(requestId);

  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: { code: 'method_not_allowed' } });
  }

  if (!authorized(req)) {
    log.warn('Unauthorized fee sweep invocation');
    return res.status(401).json({ error: { code: 'unauthorized' } });
  }

  const db = getDb();

  // Phase 13 / 07 D4: notes past their 30-day restore window. Independent of
  // fees, so it runs before the fees gate; a failure here never stops the
  // fee work below.
  let notesPurged = 0;
  try {
    notesPurged = (await purgeDeletedNotes(db, { log })).purged;
  } catch (err) {
    log.error('Notes purge failed', err);
  }

  if (!(await isEnabled('fees.enabled'))) {
    return res.status(200).json({ ok: true, skipped: 'fees_disabled', notesPurged });
  }

  // 013Fixes / 05: fees (and invoices) are plan features, Silver and up. A
  // cron passes no HTTP gate, so the sweep checks the school's plan itself.
  // Without fees: nothing is flagged, blocked or invoiced (the data stays).
  // Can't read the plan: do nothing this run.
  let plan;
  try {
    plan = await schoolPlan(db);
  } catch (err) {
    log.warn('Fee sweep skipped: the plan could not be read', { code: err?.code });
    return res.status(200).json({ ok: true, skipped: 'plan_unavailable', notesPurged });
  }
  if (plan.features.fees !== true) {
    log.info('Fee sweep skipped: fees are not in the plan', { tier: plan.tier });
    return res.status(200).json({ ok: true, skipped: 'plan_without_fees', notesPurged });
  }

  const now = new Date();
  const result = { overdueFlagged: 0, autoBlocked: 0, invoiceRun: null, notesPurged };

  try {
    const configSnap = await db.doc('fees/config').get();
    const feeConfig = { ...DEFAULT_FEE_CONFIG, ...(configSnap.exists ? configSnap.data() : {}) };

    // ---- 1. Invoice run, on the billing day only.
    //
    // Phase 12: bounded and resumable. On Cloudflare's free plan one invocation
    // gets 50 subrequests, and a student costs roughly four, so a large roster
    // spans several nights — `complete: false` says so explicitly and the
    // cursor picks up where this left off. Invoicing is idempotent per
    // (phone, period), so a resumed run can never double-charge.
    // 016Fixes / 04: suspended — no invoice run (the teacher can run it by
    // hand after reactivation); overdue flags still update.
    if (suspendedState().on) result.invoiceRun = 'paused_suspended';
    else if (plan.features.invoices === true && now.getUTCDate() === Math.min(feeConfig.billingDayOfMonth ?? 1, 28)) {
      result.invoiceRun = await runInvoiceGeneration({ actor: 'system:cron', log });
      log.info(
        result.invoiceRun.complete
          ? 'Scheduled invoice run complete'
          : 'Scheduled invoice run partial — resumes on the next firing',
        {
          issued: result.invoiceRun.issued.length,
          skipped: result.invoiceRun.skipped.length,
          remaining: result.invoiceRun.remaining,
        }
      );
    }

    // ---- 2. Overdue sweep.
    const accounts = await db.collection('fees/accounts/items').get();
    const overdue = [];
    result.deletedClosed = 0;
    result.legacySkipped = 0;

    for (const accountDoc of accounts.docs) {
      const account = accountDoc.data();
      // 004Fixes / 06: accounts are per registration, `{session}__{phone}`, and
      // carry both. A legacy per-phone account (before 004Fixes) is left alone
      // until scripts/migrateFeesPerSession.mjs splits it; never read the phone
      // from the document id.
      if (!isSessionAccountId(accountDoc.id) || !account.session || !account.phone) {
        result.legacySkipped += 1;
        continue;
      }
      const { session, phone } = account;

      // A deleted student is never overdue: flagging them wrote `overdue` back
      // to the deleted student's path. Self-heal for accounts deleted before
      // balances were closed on deletion: close it now — unless the same number
      // has since registered again, in which case the account is live.
      if (account.studentDeletedAt) {
        if ((account.balance ?? 0) !== 0) {
          // eslint-disable-next-line no-await-in-loop
          const live = await db.doc(`sessions/${session}/students/${phone}`).get();
          if (live?.exists && live.data().studentName) {
            // eslint-disable-next-line no-await-in-loop
            await accountDoc.ref.set({
              studentDeletedAt: FieldValue.delete(),
              studentDeletedBy: FieldValue.delete(),
            }, { merge: true });
          } else {
            // eslint-disable-next-line no-await-in-loop
            await closeDeletedStudentAccount({
              session,
              phone,
              recordedBy: 'system:fees-sweep',
              closeKey: String(account.studentDeletedAt.toMillis?.() ?? account.studentDeletedAt),
            });
            result.deletedClosed += 1;
            continue;
          }
        } else {
          continue;
        }
      }

      const dueAt = account.nextDueDate?.toMillis?.() ?? null;

      if (dueAt === null) continue;
      if ((account.balance ?? 0) <= 0) continue;
      if (dueAt > now.getTime()) continue;

      overdue.push({ phone, session, balance: account.balance });
    }

    // 007Fixes / 08: staff are never flagged or auto-blocked. Their balance is
    // closed when marked and charges are refused after, so this is a safety
    // net: one read of the overdue students only, and only when there are any.
    if (overdue.length > 0) {
      const snaps = await db.getAll(...overdue.map((o) => db.doc(`sessions/${o.session}/students/${o.phone}`)));
      for (let i = overdue.length - 1; i >= 0; i -= 1) {
        if (snaps[i].exists && snaps[i].data().staff === true) overdue.splice(i, 1);
      }
    }

    if (overdue.length > 0) {
      const batch = db.batch();

      for (const item of overdue) {
        batch.set(
          accountRef(db, item.session, item.phone),
          { status: 'overdue', updatedAt: FieldValue.serverTimestamp() },
          { merge: true }
        );

        if (item.session) {
          batch.set(
            db.doc(`sessions/${item.session}/students/${item.phone}`),
            {
              overdue: true,
              // Opt-in only. The derived block reason from D5 then appears with
              // no teacher involvement, reading the live balance.
              ...(feeConfig.autoBlockOnOverdue === true
                ? { blocked: true, blockedAt: FieldValue.serverTimestamp() }
                : {}),
            },
            { merge: true }
          );
        }
      }

      batch.set(
        db.doc('aggregates/dashboard'),
        { overdueCount: overdue.length, updatedAt: FieldValue.serverTimestamp() },
        { merge: true }
      );

      await batch.commit();

      result.overdueFlagged = overdue.length;
      result.autoBlocked = feeConfig.autoBlockOnOverdue === true ? overdue.length : 0;

      log.info('Overdue sweep complete', {
        flagged: result.overdueFlagged,
        autoBlocked: result.autoBlocked,
      });

      if (result.autoBlocked > 0) {
        await tryWriteAudit(
          {
            action: 'fees.auto_blocked',
            actor: 'system:cron',
            target: 'overdue_sweep',
            after: { count: result.autoBlocked },
            context: { requestId },
          },
          log
        );
      }
    }

    return res.status(200).json({ ok: true, ...result });
  } catch (err) {
    log.error('Fee sweep failed', err);
    return res.status(500).json({ error: { code: 'sweep_failed' } });
  }
}
