import { describe, it, expect } from 'vitest';
import { gapDigestEmail, gapLabel, isOpenGap, mismatchEmail } from '../../../api/_lib/nova/gapDigest.js';

/**
 * 021Fixes / 08 — layer 2: the report recipient's daily email of what Nova
 * couldn't answer, and the email straight after "Doesn't match my screen".
 * Samples were masked when stored; they are masked again here, so even an
 * older or hand-made record can't put a phone or an M-Pesa code in an email.
 */
const g = (sample, count, reason, over = {}) => ({ sample, count, reason, tab: 'fees', plan: 'silver', ...over });

describe('the daily email', () => {
  it('a line per question: how often, the tab, the plan, the reason and what is needed', () => {
    const mail = gapDigestEmail({ site: 'hill.example', date: '2026-12-11', gaps: [
      g('how do I print receipts for a parent', 3, 'no_match'),
      g('the balance shown is wrong', 1, 'mismatch', { tab: 'students' }),
      g('what does this do', 1, 'ai_error'),
    ] });
    expect(mail.subject).toBe("[Nova] 3 questions it couldn't answer yesterday: hill.example");
    expect(mail.text).toMatch(/how do I print receipts for a parent.*\n.*3 times · Fees · Silver · not in the notes\n.*Documentation: Claude will add a note/);
    expect(mail.text).toMatch(/the balance shown is wrong[\s\S]*Doesn't match the screen: Claude will check the note/);
    expect(mail.text).toMatch(/what does this do[\s\S]*Nova or AI problem/);
  });
  it('one question: singular', () => {
    expect(gapDigestEmail({ site: 'x', date: '2026-12-11', gaps: [g('a', 1, 'no_match')] }).subject).toMatch(/\] 1 question it/);
  });
  it('no phone, long number or M-Pesa code gets through', () => {
    const mail = gapDigestEmail({ site: 'x', date: '2026-12-11', gaps: [g('QHX12AB3CD from 0712345678 and 254712345678 acc 123456', 1, 'no_match')] });
    expect(mail.text).not.toMatch(/\d{6,}/);
    expect(mail.text).not.toMatch(/QHX12AB3CD/);
  });
  it('labels for every reason', () => {
    expect(gapLabel('none_of_these')).toMatch(/Claude will add a note/);
    expect(gapLabel('model_unknown')).toMatch(/Claude will add a note/);
    expect(gapLabel('forbidden_topic')).toMatch(/no action/i);
  });
});

describe('the mismatch email', () => {
  it('says which answer and what was asked, masked', () => {
    const mail = mismatchEmail({ site: 'hill.example', noteIds: ['fee-balances'], sample: 'balance for 0712345678 is wrong', tab: 'students' });
    expect(mail.subject).toBe("[Nova] An answer didn't match the screen: hill.example");
    expect(mail.text).toMatch(/fee-balances/);
    expect(mail.text).not.toMatch(/\d{6,}/);
  });
});

describe('isOpenGap', () => {
  const NOW = Date.parse('2026-12-12T05:00:00Z');
  it('resolved or not seen for 30 days: not open', () => {
    expect(isOpenGap({ status: 'open', lastAt: NOW - 86_400_000 }, NOW)).toBe(true);
    expect(isOpenGap({ status: 'resolved', lastAt: NOW }, NOW)).toBe(false);
    expect(isOpenGap({ lastAt: NOW - 31 * 86_400_000 }, NOW)).toBe(false);
  });
});
