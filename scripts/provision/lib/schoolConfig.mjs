/**
 * A school's Worker configuration — 016Fixes / 11. The pilot's wrangler.jsonc
 * with the school's name: its Worker, its SELF binding (the one cron trigger
 * dispatches through it), the same single cron, workers.dev on. Everything
 * else (assets, limits, flags, vars) is the pilot's, so every school runs the
 * same build the same way.
 */
export function stripJsonComments(text) {
  let out = ''; let inString = false; let i = 0;
  while (i < text.length) {
    const c = text[i]; const n = text[i + 1];
    if (inString) {
      out += c;
      if (c === '\\') { out += n ?? ''; i += 2; continue; }
      if (c === '"') inString = false;
      i += 1; continue;
    }
    if (c === '"') { inString = true; out += c; i += 1; continue; }
    if (c === '/' && n === '/') { while (i < text.length && text[i] !== '\n') i += 1; continue; }
    if (c === '/' && n === '*') { i = text.indexOf('*/', i + 2); i = i < 0 ? text.length : i + 2; continue; }
    out += c; i += 1;
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
}

export const WORKER_NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function schoolWranglerConfig(baseText, { workerName }) {
  if (!WORKER_NAME.test(workerName ?? '') || /online-tutoring/.test(workerName)) throw new Error(`refusing Worker name ${workerName}`);
  const base = JSON.parse(stripJsonComments(baseText));
  const config = {
    ...base,
    name: workerName,
    workers_dev: true,
    services: (base.services ?? []).map((s) => (s.binding === 'SELF' ? { ...s, service: workerName } : s)),
    triggers: { crons: ['* * * * *'] },
  };
  delete config.$schema;
  delete config.routes;
  delete config.route;
  if (!config.services.some((s) => s.binding === 'SELF')) throw new Error('the base config has no SELF binding');
  return config;
}
