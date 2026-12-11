/**
 * Starter questions per tab — 021Fixes / 05. Shown in an empty chat and
 * under a greeting. Each names the note it should land on, and that note's
 * plan feature and switches: a starter is shown only where the school can
 * use it (tests/unit/nova/suggestions.test.js checks all of this against
 * the brain, so a teacher's first tap never gets chips or a gap).
 */
export const SUGGESTIONS = Object.freeze({
  students: [
    { q: 'How do I block a student?', note: 'blocking', feature: 'basicBlocks', flags: [] },
    { q: 'How do I find a student?', note: 'student-search', feature: null, flags: [] },
    { q: 'How do I download my student list?', note: 'student-export', feature: null, flags: [] },
  ],
  approvals: [
    { q: 'How do I approve new students?', note: 'approvals', feature: null, flags: ['registration.requireApproval'] },
    { q: 'How do I approve an M-Pesa payment message?', note: 'receipts', feature: 'feePayments', flags: ['fees.enabled'] },
    { q: 'How do I find duplicate registrations?', note: 'duplicates', feature: null, flags: [] },
  ],
  fees: [
    { q: 'Where do I see who has not paid?', note: 'fee-balances', feature: 'fees', flags: ['fees.enabled'] },
    { q: 'How do I record a cash payment?', note: 'record-payment', feature: 'feePayments', flags: ['fees.enabled'] },
    { q: 'How do I block students for unpaid fees?', note: 'fee-blocks', feature: 'feeBlocks', flags: ['fees.enabled'] },
  ],
  whatsapp: [
    { q: 'How do I send an SMS to all parents?', note: 'sms-send', feature: 'bulkSms', flags: ['sms.enabled'] },
    { q: 'How do I message one parent on WhatsApp?', note: 'whatsapp-one', feature: 'whatsappOneToOne', flags: [] },
    { q: 'Where do I see the SMS I sent?', note: 'sms-history', feature: 'bulkSms', flags: ['sms.enabled'] },
  ],
  staff: [
    { q: 'How do I give another teacher a login?', note: 'staff-logins', feature: null, flags: [] },
    { q: 'How do I add a teacher who joins classes?', note: 'staff-attendees', feature: null, flags: [] },
  ],
  calendar: [
    { q: 'How do I add an event to the calendar?', note: 'calendar-events', feature: 'calendar', flags: ['calendar.enabled'] },
  ],
  setup: [
    { q: 'How do I set my class link?', note: 'class-link', feature: null, flags: [] },
    { q: 'How do I add a new class?', note: 'sessions-classes', feature: 'sessions', flags: [] },
    { q: 'How do I share my registration link?', note: 'registration', feature: null, flags: [] },
  ],
  billing: [
    { q: 'How do I renew my plan?', note: 'billing-renew', feature: null, flags: [] },
    { q: 'How do I change my plan?', note: 'billing-change-plan', feature: null, flags: [] },
    { q: 'What does my plan include?', note: 'usage-limits', feature: null, flags: [] },
  ],
});

/** Up to 3 starters for this tab that the school can use. */
export function suggestionsFor(tab, { features = {}, flags = {}, locked = false } = {}) {
  const list = SUGGESTIONS[locked ? 'billing' : tab] ?? SUGGESTIONS.students;
  return list
    .filter((s) => (!s.feature || features[s.feature] === true) && s.flags.every((f) => flags[f] === true))
    .slice(0, 3)
    .map((s) => s.q);
}
