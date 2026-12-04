import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/**
 * The owner console's signed requests — 013Fixes / 37-38 (owner suggestion 9);
 * 016Fixes / 03: the signature covers the body, and each school has its own
 * secret (CONSOLE_SECRET on that school's Worker; the console keeps a copy).
 *
 * A request is signed over its method, host, path, timestamp and the SHA-256
 * of its body, so a captured signature only works for that one school, path
 * and body, for 5 minutes:
 *
 *   x-console-timestamp  milliseconds since the epoch
 *   x-console-signature  hex HMAC-SHA256(CONSOLE_SECRET,
 *                          "METHOD\nhost\npath\ntimestamp\nsha256hex(body)")
 *
 * A GET has an empty body (the hash of ""). Until every console signs this
 * way, a GET may still carry the 013Fixes signature (no body line):
 * `allowLegacy` accepts it, for GET only (it has no body to protect).
 *
 * Used by the school (verify) and the console (sign) — the same bytes on both
 * sides (tests/unit/fixes013/consoleSignature.test.js, fixes016).
 */

export const TIMESTAMP_HEADER = 'x-console-timestamp';
export const SIGNATURE_HEADER = 'x-console-signature';
export const MAX_SKEW_MS = 5 * 60_000;

export const bodyHash = (body = '') => createHash('sha256').update(typeof body === 'string' || Buffer.isBuffer(body) ? body : String(body)).digest('hex');

/** 013Fixes: no body line (GET only, while the console moves over). */
export const legacySigningString = ({ method, host, path, timestamp }) =>
  `${String(method).toUpperCase()}\n${String(host).toLowerCase()}\n${path}\n${timestamp}`;

export const signingString = ({ method, host, path, timestamp, body = '' }) =>
  `${legacySigningString({ method, host, path, timestamp })}\n${bodyHash(body)}`;

export function signConsoleRequest(secret, { method = 'GET', host, path, timestamp = Date.now(), body = '' }) {
  const signature = createHmac('sha256', secret).update(signingString({ method, host, path, timestamp, body })).digest('hex');
  return { [TIMESTAMP_HEADER]: String(timestamp), [SIGNATURE_HEADER]: signature };
}

function matches(secret, text, given) {
  const expected = createHmac('sha256', secret).update(text).digest();
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** @returns {{ ok: boolean, legacy?: boolean, reason?: 'missing'|'stale'|'bad_signature' }} */
export function verifyConsoleRequest(secret, { method, host, path, timestamp, signature, body = '', allowLegacy = false, now = Date.now() }) {
  if (!timestamp || !signature) return { ok: false, reason: 'missing' };
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(now - ts) > MAX_SKEW_MS) return { ok: false, reason: 'stale' };
  const given = /^[0-9a-f]{64}$/i.test(String(signature)) ? Buffer.from(String(signature), 'hex') : null;
  if (!given) return { ok: false, reason: 'bad_signature' };
  const parts = { method, host, path, timestamp: String(timestamp) };
  if (matches(secret, signingString({ ...parts, body }), given)) return { ok: true };
  if (allowLegacy && String(method).toUpperCase() === 'GET' && matches(secret, legacySigningString(parts), given)) {
    return { ok: true, legacy: true };
  }
  return { ok: false, reason: 'bad_signature' };
}
