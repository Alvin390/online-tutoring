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
  /**
   * SMS is unlocked: the school name saved and a test SMS sent from Messages →
   * SMS (api/messages/sms.js `unlockedAt`). 021Fixes / 03: there is no fee
   * amount check, because no screen sets fee amounts; a check must always be
   * one the teacher can complete.
   */
  smsReady: async (db) => Boolean((await data(db, 'config/smsSetup'))?.unlockedAt),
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
