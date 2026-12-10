/**
 * "Is it set up?" checks a note can name — 021Fixes / 01. Each reads the one
 * document the screens already read. A failed read counts as set up: Nova must
 * never tell a school something is missing because of its own error.
 */
import { readMpesaStatus, modeOf } from '../mpesaStatus.js';

const data = async (db, path) => {
  const snap = await db.doc(path).get();
  return snap.exists ? snap.data() ?? {} : null;
};

export const SETUP_CHECKS = Object.freeze({
  /** SMS goes out under the school's name, set on Messages → SMS. */
  smsSchoolName: async (db) => String((await data(db, 'config/smsSetup'))?.schoolName ?? '').trim().length > 0,
  /** Balances need at least one fee amount (Fees → fee settings). */
  feeConfig: async (db) => Object.values((await data(db, 'fees/config'))?.defaultFeeByClass ?? {}).some((v) => Number(v) > 0),
  /** Pay now needs M-Pesa switched on for the school (test or live). */
  mpesaLive: async (db) => modeOf(await readMpesaStatus(db)) !== 'off',
});

/** Runs the named checks in parallel: `{ [id]: boolean }`. */
export async function runSetupChecks(db, ids) {
  const results = await Promise.all(
    [...new Set(ids)].map(async (id) => {
      try { return [id, await SETUP_CHECKS[id](db)]; } catch { return [id, true]; }
    }),
  );
  return Object.fromEntries(results);
}
