import { createHash, createHmac } from 'node:crypto';

/**
 * The console's request signature — 016Fixes / 11. The SAME scheme as
 * api/_lib/consoleSignature.js (a parity test keeps them equal), copied here
 * so the provisioning scripts run on their own (the workflows copy this
 * folder aside, then check out the pilot's commit to build it):
 *   HMAC-SHA256(secret, METHOD \n host \n path \n timestamp \n sha256hex(body))
 */
export const TIMESTAMP_HEADER = 'x-console-timestamp';
export const SIGNATURE_HEADER = 'x-console-signature';

export const bodyHash = (body = '') => createHash('sha256').update(body).digest('hex');

export function signRequest(secret, { method, host, path, timestamp = Date.now(), body = '' }) {
  if (!secret) throw new Error('no signing secret');
  const signature = createHmac('sha256', secret)
    .update(`${method.toUpperCase()}\n${host}\n${path}\n${timestamp}\n${bodyHash(body)}`).digest('hex');
  return { [TIMESTAMP_HEADER]: String(timestamp), [SIGNATURE_HEADER]: signature };
}
