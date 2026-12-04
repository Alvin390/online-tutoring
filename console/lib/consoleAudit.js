/**
 * The console's own audit trail — 016Fixes / 07-08: who changed which login,
 * and each suspend, reactivate and delete request. KV key "audit", newest
 * first, the last 200. Never a password, a secret or a message body.
 */

const KEY = 'audit';
export const AUDIT_KEEP = 200;

export async function readAudit(kv) {
  const list = await kv.get(KEY, 'json');
  return Array.isArray(list) ? list : [];
}

export async function writeAudit(kv, entry, now = Date.now()) {
  const safe = {
    at: now,
    action: String(entry.action ?? ''),
    school: entry.school ? { id: entry.school.id, name: entry.school.name } : null,
    detail: entry.detail ?? null,
    outcome: entry.outcome ?? null,
  };
  const list = await readAudit(kv);
  await kv.put(KEY, JSON.stringify([safe, ...list].slice(0, AUDIT_KEEP)));
  return safe;
}
