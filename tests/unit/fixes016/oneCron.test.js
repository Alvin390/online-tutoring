import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * 016Fixes / 02 — one cron trigger per school (Cloudflare's free plan: 5 per
 * account). Every minute the Worker runs whatever is due; each group of sweeps
 * that used to be its own trigger keeps its own invocation (a self service
 * binding), so the sweeps keep their own subrequest and CPU budgets.
 */

const ROOT = resolve(__dirname, '../../..');
// The same comment-aware JSONC reader as tests/unit/worker.test.js.
function parseJsonc(text) {
  let out = '';
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];

    if (inString) {
      out += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }

    if (char === '"') {
      inString = true;
      out += char;
      continue;
    }

    if (char === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
      out += '\n';
      continue;
    }

    if (char === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1;
      i += 1;
      continue;
    }

    out += char;
  }

  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}
let worker; let config;

// The four triggers before 016Fixes, exactly as Cloudflare fired them.
const OLD = {
  '0 * * * *': (m, h) => m === 0,
  '0 2 * * *': (m, h) => m === 0 && h === 2,
  '*/10 * * * *': (m) => m % 10 === 0,
  '* * * * *': () => true,
};

beforeAll(async () => {
  worker = await import('../../../worker/index.js');
  config = parseJsonc(readFileSync(resolve(ROOT, 'wrangler.jsonc'), 'utf8'));
});

describe('the single trigger', () => {
  it('wrangler.jsonc has exactly one cron trigger, every minute', () => {
    expect(config.triggers.crons).toEqual(['* * * * *']);
  });

  it('the Worker is bound to itself (SELF), by its own name', () => {
    expect(config.services).toEqual(expect.arrayContaining([{ binding: 'SELF', service: config.name }]));
  });

  it('every group is the old trigger list, unchanged (same sweeps, same order)', () => {
    expect(Object.keys(worker.CRON_SCHEDULE_TO_SWEEP).sort()).toEqual(Object.keys(OLD).sort());
    for (const expr of Object.keys(worker.CRON_SCHEDULE_TO_SWEEP)) {
      const [, , dom, mon, dow] = expr.split(' ');
      expect([dom, mon, dow], expr).toEqual(['*', '*', '*']);
    }
  });

  it('over all 1,440 minutes of a day, the due groups are exactly the triggers that fired before', () => {
    const day = Date.parse('2026-12-04T00:00:00Z');
    for (let i = 0; i < 1440; i += 1) {
      const at = new Date(day + i * 60_000);
      const m = at.getUTCMinutes(); const h = at.getUTCHours();
      const before = Object.keys(OLD).filter((expr) => OLD[expr](m, h)).sort();
      expect(worker.dueGroups(at).sort(), at.toISOString()).toEqual(before);
    }
  });

  it('at 02:00 UTC all four groups are due; at an ordinary minute only the every-minute one', () => {
    expect(worker.dueGroups(new Date('2026-12-04T02:00:00Z')).length).toBe(4);
    expect(worker.dueGroups(new Date('2026-12-04T13:37:00Z'))).toEqual(['* * * * *']);
  });
});
