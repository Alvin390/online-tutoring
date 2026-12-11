/**
 * 017Fixes — a new school's switches (config/flags). The code's defaults are
 * all off (each feature shipped behind one), and the pilot's were switched on
 * by hand, so a school made from the console had nothing, not even billing.
 *
 * On for every school: what the school may use is its PACKAGE's business
 * (api/_lib/plans.js), and a feature that needs setting up (SMS, M-Pesa) waits
 * at its own setup. Off: admission numbers (an owner decision per school; off
 * on the pilot) and the retired phone sign-in.
 */
export const NEW_SCHOOL_FLAGS = Object.freeze({
  'auth.roles': true,
  'auth.studentIdentity': false,
  'auth.legacyStudentRead': true,
  'billing.enabled': true,
  'registration.requireApproval': true,
  'links.googleMeet': true,
  'sessions.teacherDefined': true,
  'notes.enabled': true,
  'fees.enabled': true,
  'calendar.enabled': true,
  'whatsapp.broadcast': true,
  'whatsapp.advanced': true,
  'payments.daraja': true,
  'checkin.admissionNumbers': false,
  'sms.enabled': true,
  'payments.oneUsePerMpesa': true,
  // 021Fixes: new schools start with Nova on (owner).
  'nova.enabled': true,
});

/**
 * For the hourly sweep: a school the console set up before its setup wrote the
 * switches gets them. Never touches switches that exist, nor a school the
 * console didn't set up. One read an hour. @returns {Promise<boolean>} written
 */
export async function ensureSchoolFlags(db) {
  const ref = db.doc('config/flags');
  if ((await ref.get()).exists) return false;
  const platform = await db.doc('config/platform').get();
  if (!platform.exists || !platform.data().setup) return false;
  await ref.create({ ...NEW_SCHOOL_FLAGS });
  return true;
}
