/**
 * What Nova never passes on — 021Fixes / 04. Teachers paste M-Pesa messages
 * and phone numbers into the chat; these are masked before the text reaches
 * the model or a stored gap sample. Student names are already tokens ([S1])
 * by then (phase 06). Pure.
 */

// The app's M-Pesa code shape (receiptApproval.js mpesaCodeFrom): 10 letters
// and digits with at least one of each. Any case, as teachers type it.
const MPESA_CODE = /\b(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{10}\b/g;
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/g;
// Six or more digits, allowing spaces and dashes between them: phones,
// account and till numbers. Amounts are shorter or carry commas.
const NUMBER = /\+?\d(?:[\s-]?\d){5,}/g;

export function redact(text) {
  return String(text ?? '')
    .replace(EMAIL, '[email]')
    .replace(MPESA_CODE, '[code]')
    .replace(NUMBER, '[number]');
}
