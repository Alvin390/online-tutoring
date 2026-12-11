// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { redact } from '../../../api/_lib/nova/redact.js';

/**
 * 021Fixes / 04: teachers paste M-Pesa messages and phone numbers into Nova.
 * They are masked before anything reaches the model or a stored gap.
 */
describe('redact', () => {
  it('masks M-Pesa codes, in any case', () => {
    expect(redact('SL12ABC3DE Confirmed. Ksh1,500.00 sent')).toBe('[code] Confirmed. Ksh1,500.00 sent');
    expect(redact('the code sl12abc3de was refused')).toBe('the code [code] was refused');
  });
  it('masks phone numbers however they are typed', () => {
    for (const p of ['+254712345678', '0712345678', '0712 345 678', '254-712-345-678']) expect(redact(`call ${p} please`), p).toBe('call [number] please');
  });
  it('masks emails', () => {
    expect(redact('send it to jane.doe@example.com')).toBe('send it to [email]');
  });
  it('keeps what a how-to question needs', () => {
    for (const t of ['how do I record 1500 for Form 3', 'block for 2,500', 'class at 4:30', 'Grade 10 subjects', 'is [S1] blocked']) expect(redact(t), t).toBe(t);
  });
});
