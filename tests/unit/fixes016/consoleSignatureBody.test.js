import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import {
  signConsoleRequest, verifyConsoleRequest, legacySigningString, bodyHash, TIMESTAMP_HEADER, SIGNATURE_HEADER,
} from '../../../api/_lib/consoleSignature.js';

/**
 * 016Fixes / 03 — the console's signature covers the body (a write can't be
 * replayed with another body), and the 013Fixes GET signature is still
 * accepted where asked (the status link, until the console is redeployed).
 */

const SECRET = 'unit-console-secret-016';
const NOW = 1_764_900_000_000;
const POST = { method: 'POST', host: 'school-b.example', path: '/api/platform/setup', timestamp: NOW };
const BODY = JSON.stringify({ owner: { email: 'o@example.com' } });

const verify = (h, over = {}) => verifyConsoleRequest(SECRET, {
  ...POST, body: BODY, timestamp: h[TIMESTAMP_HEADER], signature: h[SIGNATURE_HEADER], now: NOW, ...over,
});

describe('signatures over the body', () => {
  it('the hash of the body is part of what is signed', () => {
    const h = signConsoleRequest(SECRET, { ...POST, body: BODY });
    const expected = createHmac('sha256', SECRET).update(`POST\nschool-b.example\n/api/platform/setup\n${NOW}\n${bodyHash(BODY)}`).digest('hex');
    expect(h[SIGNATURE_HEADER]).toBe(expected);
    expect(verify(h)).toEqual({ ok: true });
  });

  it('a body changed after signing is refused', () => {
    const h = signConsoleRequest(SECRET, { ...POST, body: BODY });
    expect(verify(h, { body: BODY.replace('o@', 'x@') })).toMatchObject({ ok: false, reason: 'bad_signature' });
  });

  it('bytes and text hash the same', () => {
    expect(bodyHash(Buffer.from(BODY, 'utf8'))).toBe(bodyHash(BODY));
  });

  it('the 013Fixes signature (no body line): only for a GET, and only when allowed', () => {
    const get = { method: 'GET', host: 'school-b.example', path: '/api/platform/status', timestamp: NOW };
    const legacy = createHmac('sha256', SECRET).update(legacySigningString(get)).digest('hex');
    const v = (over) => verifyConsoleRequest(SECRET, { ...get, timestamp: String(NOW), signature: legacy, now: NOW, ...over });
    expect(v({})).toMatchObject({ ok: false });
    expect(v({ allowLegacy: true })).toEqual({ ok: true, legacy: true });
    const postLegacy = createHmac('sha256', SECRET).update(legacySigningString(POST)).digest('hex');
    expect(verifyConsoleRequest(SECRET, { ...POST, timestamp: String(NOW), signature: postLegacy, now: NOW, allowLegacy: true })).toMatchObject({ ok: false });
  });
});
