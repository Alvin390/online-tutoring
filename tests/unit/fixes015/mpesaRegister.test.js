import { describe, it, expect } from 'vitest';
import {
  messageCode, claim, release, spend, allowFor, moveHolder, useKey, holderKey, STUDENT_WORDS, SWITCH,
} from '../../../api/_lib/mpesaRegister.js';
import { DEFAULT_FLAGS as SERVER_FLAGS } from '../../../api/_lib/flags.js';
import { DEFAULT_FLAGS as CLIENT_FLAGS } from '../../../src/shared/config/flags.js';

/** 015Fixes / 00: one M-Pesa message, one use (the register's rules, pure). */

const NOW = 1_764_000_000_000;
const A = { session: 'morning', phone: '+254700000001' };
const B = { session: 'evening', phone: '+254700000002' };
const A_EVENING = { session: 'evening', phone: '+254700000001' };
const MSG = 'UKA1B2C3D4 Confirmed. Ksh1,500.00 sent to FOCUS TUITION on 1/12/26 at 7:02 PM.';

const claimed = (who, kind = 'reg', doc = null) => {
  const r = claim(doc, { code: 'UKA1B2C3D4', kind, ...who, now: NOW });
  expect(r.ok).toBe(true);
  return r.doc;
};

describe('the switch', () => {
  it('is in both flag lists, off by default', () => {
    expect(SWITCH).toBe('payments.oneUsePerMpesa');
    expect(SERVER_FLAGS[SWITCH]).toBe(false);
    expect(CLIENT_FLAGS[SWITCH]).toBe(false);
  });
});

describe('messageCode', () => {
  it('reads the code in any letter case, upper-cased, with the key reading O as 0', () => {
    expect(messageCode(MSG)).toEqual({ code: 'UKA1B2C3D4', key: 'UKA1B2C3D4' });
    expect(messageCode('uka1b2c3d4 confirmed. ksh500')).toEqual({ code: 'UKA1B2C3D4', key: 'UKA1B2C3D4' });
    expect(messageCode('UKO1B2C3D4 Confirmed.')).toEqual({ code: 'UKO1B2C3D4', key: 'UK01B2C3D4' });
    expect(messageCode('UK01B2C3D4 Confirmed.').key).toBe(messageCode('UKO1B2C3D4 Confirmed.').key);
  });
  it('is null when the message has no code', () => {
    expect(messageCode('Paid cash to the teacher')).toBeNull();
    expect(messageCode('CONFIRMED. Ksh1,500.00 sent')).toBeNull();
    expect(messageCode('')).toBeNull();
    expect(messageCode(null)).toBeNull();
  });
});

describe('claim', () => {
  it('a new code is claimed as a pending use with its holder', () => {
    const doc = claimed(A);
    expect(doc.code).toBe('UKA1B2C3D4');
    expect(doc.uses[useKey('reg', A.session, A.phone)]).toMatchObject({ kind: 'reg', state: 'pending', ...A });
    expect(doc.holders).toEqual([holderKey(A.session, A.phone)]);
  });
  it('the same registration again (a retry or resubmit) is fine and changes nothing', () => {
    const doc = claimed(A);
    const again = claim(doc, { code: 'UKA1B2C3D4', kind: 'reg', ...A, now: NOW + 1 });
    expect(again).toMatchObject({ ok: true, changed: false });
  });
  it('another student is refused, with who holds it', () => {
    const r = claim(claimed(A), { code: 'UKA1B2C3D4', kind: 'reg', ...B, now: NOW });
    expect(r.ok).toBe(false);
    expect(r.heldBy).toMatchObject({ kind: 'reg', ...A });
  });
  it('the same phone in the other session is refused (each session is paid separately)', () => {
    expect(claim(claimed(A), { code: 'UKA1B2C3D4', kind: 'reg', ...A_EVENING, now: NOW }).ok).toBe(false);
  });
  it("the same student's registration message as a fee receipt is refused", () => {
    expect(claim(claimed(A), { code: 'UKA1B2C3D4', kind: 'fee', ...A, now: NOW }).ok).toBe(false);
  });
  it('a fee receipt re-pasted while pending is fine; once spent it is refused', () => {
    const doc = claimed(A, 'fee');
    expect(claim(doc, { code: 'UKA1B2C3D4', kind: 'fee', ...A, now: NOW }).ok).toBe(true);
    const spent = spend(doc, { code: 'UKA1B2C3D4', kind: 'fee', ...A, receiptId: 'r1', now: NOW }).doc;
    const r = claim(spent, { code: 'UKA1B2C3D4', kind: 'fee', ...A, now: NOW });
    expect(r.ok).toBe(false);
    expect(r.heldBy).toMatchObject({ kind: 'fee', ...A });
  });
  it('a student the teacher allowed may use it', () => {
    const doc = allowFor(claimed(A), { ...B, by: 'teacher-1', now: NOW });
    const r = claim(doc, { code: 'UKA1B2C3D4', kind: 'reg', ...B, now: NOW });
    expect(r.ok).toBe(true);
    expect(r.doc.holders).toEqual([holderKey(A.session, A.phone), holderKey(B.session, B.phone)]);
  });
  it("the teacher's force puts a refused use through and allows it (a spent fee goes back to pending)", () => {
    const spent = spend(claimed(A, 'fee'), { code: 'UKA1B2C3D4', kind: 'fee', ...A, receiptId: 'r1', now: NOW }).doc;
    const r = claim(spent, { code: 'UKA1B2C3D4', kind: 'fee', ...A, now: NOW, force: 'teacher-1' });
    expect(r.ok).toBe(true);
    expect(r.doc.uses[useKey('fee', A.session, A.phone)].state).toBe('pending');
    expect(r.doc.allowed[holderKey(A.session, A.phone)]).toMatchObject({ by: 'teacher-1' });
    const other = claim(claimed(A), { code: 'UKA1B2C3D4', kind: 'reg', ...B, now: NOW, force: 'teacher-1' });
    expect(other.ok).toBe(true);
  });
  it('does not change the document it was given', () => {
    const doc = claimed(A);
    const before = JSON.stringify(doc);
    claim(doc, { code: 'UKA1B2C3D4', kind: 'reg', ...B, now: NOW, force: 't' });
    expect(JSON.stringify(doc)).toBe(before);
  });
});

describe('release', () => {
  it('drops the use, and the holder once they have no use left', () => {
    let doc = claimed(A);
    doc = allowFor(doc, { ...B, by: 't', now: NOW });
    doc = claim(doc, { code: 'UKA1B2C3D4', kind: 'reg', ...B, now: NOW }).doc;
    const r = release(doc, { kind: 'reg', ...A });
    expect(r.empty).toBe(false);
    expect(Object.keys(r.doc.uses)).toEqual([useKey('reg', B.session, B.phone)]);
    expect(r.doc.holders).toEqual([holderKey(B.session, B.phone)]);
    expect(release(r.doc, { kind: 'reg', ...B }).empty).toBe(true);
  });
  it('releasing a use that is not there changes nothing', () => {
    expect(release(claimed(A), { kind: 'fee', ...A }).changed).toBe(false);
    expect(release(null, { kind: 'fee', ...A }).changed).toBe(false);
  });
});

describe('spend (approval)', () => {
  it('pending becomes spent with the receipt id', () => {
    const r = spend(claimed(A, 'fee'), { code: 'UKA1B2C3D4', kind: 'fee', ...A, receiptId: 'r1', now: NOW });
    expect(r.ok).toBe(true);
    expect(r.doc.uses[useKey('fee', A.session, A.phone)]).toMatchObject({ state: 'spent', receiptId: 'r1' });
  });
  it('the same receipt approved again is fine (approving twice, Undo then approve)', () => {
    const doc = spend(claimed(A, 'fee'), { code: 'UKA1B2C3D4', kind: 'fee', ...A, receiptId: 'r1', now: NOW }).doc;
    expect(spend(doc, { code: 'UKA1B2C3D4', kind: 'fee', ...A, receiptId: 'r1', now: NOW })).toMatchObject({ ok: true, changed: false });
  });
  it('a spent fee approved for another receipt is refused', () => {
    const doc = spend(claimed(A, 'fee'), { code: 'UKA1B2C3D4', kind: 'fee', ...A, receiptId: 'r1', now: NOW }).doc;
    expect(spend(doc, { code: 'UKA1B2C3D4', kind: 'fee', ...A, receiptId: 'r2', now: NOW }).ok).toBe(false);
  });
  it('a registration message approved again is fine', () => {
    const doc = spend(claimed(A), { code: 'UKA1B2C3D4', kind: 'reg', ...A, receiptId: 'r1', now: NOW }).doc;
    expect(spend(doc, { code: 'UKA1B2C3D4', kind: 'reg', ...A, receiptId: 'r2', now: NOW }).ok).toBe(true);
  });
  it('a receipt from before the switch is claimed and spent at once', () => {
    const r = spend(null, { code: 'UKA1B2C3D4', kind: 'fee', ...A, receiptId: 'r1', now: NOW });
    expect(r.ok).toBe(true);
    expect(r.doc.uses[useKey('fee', A.session, A.phone)].state).toBe('spent');
  });
  it('held by someone else: refused unless allowed or forced', () => {
    expect(spend(claimed(A), { code: 'UKA1B2C3D4', kind: 'fee', ...B, receiptId: 'r1', now: NOW }).ok).toBe(false);
    const allowed = allowFor(claimed(A), { ...B, by: 't', now: NOW });
    expect(spend(allowed, { code: 'UKA1B2C3D4', kind: 'fee', ...B, receiptId: 'r1', now: NOW }).ok).toBe(true);
    const forced = spend(claimed(A), { code: 'UKA1B2C3D4', kind: 'fee', ...B, receiptId: 'r1', now: NOW, force: 't' });
    expect(forced.ok).toBe(true);
    expect(forced.doc.allowed[holderKey(B.session, B.phone)]).toBeTruthy();
  });
});

describe('moveHolder (a student moved to another number)', () => {
  it('moves the uses, the holder and the allowance to the new number', () => {
    let doc = allowFor(claimed(A), { ...A, by: 't', now: NOW });
    doc = claim(doc, { code: 'UKA1B2C3D4', kind: 'fee', ...A, now: NOW }).doc;
    const moved = moveHolder(doc, { session: 'morning', from: A.phone, to: '+254700000009' });
    expect(Object.keys(moved.uses).sort()).toEqual(['fee:morning:+254700000009', 'reg:morning:+254700000009']);
    expect(moved.uses['reg:morning:+254700000009'].phone).toBe('+254700000009');
    expect(moved.holders).toEqual(['morning/+254700000009']);
    expect(Object.keys(moved.allowed)).toEqual(['morning/+254700000009']);
  });
});

describe('the words', () => {
  it("never say whose message it is", () => {
    expect(STUDENT_WORDS).toBe('This M-Pesa message has already been used. Paste the message for your own payment, or ask your teacher.');
  });
});
