import { createHandler } from '../_lib/handler.js';
import { z, tierSchema } from '../_lib/validate.js';
import { ApiError } from '../_lib/errors.js';
import { tryWriteAudit } from '../_lib/audit.js';
import { PAYMENT_METHODS } from '../_lib/payments.js';
import { requireConsoleSignature, runSetup, maskEmail } from '../_lib/platformSetup.js';

/**
 * POST /api/platform/setup — 016Fixes / 03 (owner answers 4 and 5). The owner
 * console's ONE-TIME setup of a new school: three logins (the school owner,
 * the superadmin, the developer) and the first state. Signed with this
 * school's CONSOLE_SECRET over the body; with no secret: 404.
 *
 *   owner, superadmin, developer  { email, password }  (12+ characters)
 *   state  gift { tier, until? } | trial { tier, days }
 *          | paid { tier, months, amountKes, method, code?, note?, paidAt? }
 *          | not_started { tier }
 *
 * Also the school's feature switches (017Fixes; schoolFlags.js). Writes
 * nothing else (no sessions: owner answer 6). Refused once set up
 * (409), except the same setup repeated (a retry), which answers the same.
 * Passwords are never stored, logged, audited or returned.
 */

const login = z.object({
  email: z.string().trim().toLowerCase().email().max(320),
  password: z.string().min(12).max(256),
}).strict();
const state = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('gift'), tier: tierSchema, until: z.number().int().positive().optional() }).strict(),
  z.object({ kind: z.literal('trial'), tier: tierSchema, days: z.number().int().min(1).max(90) }).strict(),
  z.object({
    kind: z.literal('paid'), tier: tierSchema, months: z.number().int().min(1).max(12),
    amountKes: z.number().int().min(1).max(10_000_000), method: z.enum(PAYMENT_METHODS),
    code: z.string().trim().max(20).optional(), note: z.string().trim().max(300).optional(),
    paidAt: z.number().int().positive().optional(),
  }).strict(),
  z.object({ kind: z.literal('not_started'), tier: tierSchema }).strict(),
]);
// Exported for the console's parity test (tests/unit/console/newSchool.test.js).
export const setupBodySchema = z.object({ owner: login, superadmin: login, developer: login, state }).strict()
  .refine((b) => new Set([b.owner.email, b.superadmin.email, b.developer.email]).size === 3, { message: 'Use three different emails.' })
  .refine((b) => [b.owner, b.superadmin, b.developer].every((l) => l.password.toLowerCase() !== l.email), { message: 'A password cannot be the email.' });

export default createHandler({
  method: 'POST',
  // Works during maintenance and while suspended: it is the platform owner's.
  maintenance: false,
  rawBody: true,
  rateLimit: { bucket: 'platform_setup', limit: 20, windowSeconds: 3600, keyBy: 'ip' },
  handle: async ({ req, raw, log, waitUntil }) => {
    requireConsoleSignature(req, raw, log);
    let parsed;
    try { parsed = JSON.parse(Buffer.from(raw ?? []).toString('utf8') || '{}'); } catch { throw new ApiError(400, 'bad_json', 'That was not valid JSON.'); }
    const result = setupBodySchema.safeParse(parsed);
    if (!result.success) {
      throw new ApiError(400, 'invalid_body', result.error.issues.map((i) => i.message).join(' '), { expose: true });
    }
    const body = result.data;
    if (body.state.kind === 'gift' && body.state.until && body.state.until <= Date.now()) {
      throw new ApiError(400, 'bad_date', 'Choose a date in the future.');
    }
    const answer = await runSetup(body, { log });
    if (!answer.repeated) {
      waitUntil(tryWriteAudit({
        action: 'platform.setup', actor: 'console', actorRole: 'platform', target: 'subscription/current',
        after: {
          owner: maskEmail(body.owner.email), superadmin: maskEmail(body.superadmin.email), developer: maskEmail(body.developer.email),
          state: body.state.kind, tier: body.state.tier,
        },
        context: { requestId: log.requestId },
      }, log));
    }
    return answer;
  },
});
