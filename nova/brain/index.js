/**
 * Every Nova note, by explicit list — 021Fixes / 01. A note file not listed
 * here fails tests/unit/nova/brainSchema.test.js. The Worker never reads the
 * notes directly: it loads index.generated.json (`npm run nova:index`).
 */
export const NOTE_IDS = Object.freeze([
  'billing-renew',
  'class-link',
  'student-search',
]);
