import { createHandler } from '../_lib/handler.js';
import { z } from '../_lib/validate.js';
import { ApiError } from '../_lib/errors.js';
import { tryWriteAudit } from '../_lib/audit.js';
import { requireConsoleSignature, setLogin, maskEmail } from '../_lib/platformSetup.js';

/**
 * POST /api/platform/admin — 016Fixes / 03 (owner answer 5). The owner
 * console's changes to a school, signed with its CONSOLE_SECRET over the body:
 *
 *   setSuperadmin { email?, password? }  the superadmin's login
 *   setDeveloper  { email?, password? }  the developer login (and devLoginEmail)
 *
 * Passwords are never stored, logged, audited or returned. With no secret: 404.
 */

const change = {
  email: z.string().trim().toLowerCase().email().max(320).optional(),
  password: z.string().min(12).max(256).optional(),
};
const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('setSuperadmin'), ...change }).strict(),
  z.object({ action: z.literal('setDeveloper'), ...change }).strict(),
]);

export default createHandler({
  method: 'POST',
  maintenance: false,
  rawBody: true,
  rateLimit: { bucket: 'platform_admin', limit: 60, windowSeconds: 3600, keyBy: 'ip' },
  handle: async ({ req, raw, log, waitUntil }) => {
    requireConsoleSignature(req, raw, log);
    let parsed;
    try { parsed = JSON.parse(Buffer.from(raw ?? []).toString('utf8') || '{}'); } catch { throw new ApiError(400, 'bad_json', 'That was not valid JSON.'); }
    const result = schema.safeParse(parsed);
    if (!result.success) throw new ApiError(400, 'invalid_body', 'Not a valid request.', { expose: true });
    const body = result.data;

    if (body.action === 'setSuperadmin' || body.action === 'setDeveloper') {
      if (!body.email && !body.password) throw new ApiError(400, 'nothing_to_change', 'Give a new email, a new password, or both.');
      if (body.password && body.email && body.password.toLowerCase() === body.email) throw new ApiError(400, 'weak_password', 'A password cannot be the email.');
      const kind = body.action === 'setSuperadmin' ? 'superadmin' : 'developer';
      const done = await setLogin(kind, { email: body.email, password: body.password }, { log });
      waitUntil(tryWriteAudit({
        action: `platform.${kind}_login_set`, actor: 'console', actorRole: 'platform', target: done.uid,
        before: { email: maskEmail(done.before?.email) }, after: { email: maskEmail(done.email), password: Boolean(body.password) },
        context: { requestId: log.requestId },
      }, log));
      return { ok: true, kind, email: done.email };
    }
    throw new ApiError(400, 'bad_action', 'Unknown action.');
  },
});
