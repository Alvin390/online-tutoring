/**
 * Every Nova note, by explicit list — 021Fixes / 01. A note file not listed
 * here fails tests/unit/nova/brainSchema.test.js. The Worker never reads the
 * notes directly: it loads index.generated.json (`npm run nova:index`).
 */
export const NOTE_IDS = Object.freeze([
  'admission-numbers',
  'approvals',
  'billing-renew',
  'blocking',
  'class-link',
  'duplicates',
  'preclass-reminders',
  'private-notes',
  'registration',
  'scheduled-blocks',
  'sessions-classes',
  'staff-attendees',
  'staff-logins',
  'student-details',
  'student-export',
  'student-search',
  'usage-limits',
]);
