import { apiPost } from './client';

/**
 * Refused payments — 015Fixes / 05 (POST /api/students/mpesa). Teacher only;
 * imported only by the lazy Refused payments panel.
 */

const call = (body) => apiPost('/api/students/mpesa', body);

/** Open refusals (30 days, newest first). */
export const listRefusedPayments = () => call({ action: 'list' });
/** Put the refused submission through, the M-Pesa message allowed. Refusal: cannot_accept. */
export const acceptRefusedPayment = (id) => call({ action: 'accept', id });
/** Close it; the student stays refused. */
export const dismissRefusedPayment = (id) => call({ action: 'dismiss', id });
