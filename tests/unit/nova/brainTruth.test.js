// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadNotes } from '../../../nova/brain/load.node.js';
import { FEATURE_KEYS } from '../../../api/_lib/plans.js';
import { DEFAULT_FLAGS } from '../../../src/shared/config/flags.js';
import { SETUP_CHECKS } from '../../../api/_lib/nova/setupChecks.js';
import { DASHBOARD_TABS } from '../../../src/features/dashboard/nav/dashboardTabs.js';
import { FORBIDDEN_TOPICS } from '../../../nova/brain/text.js';

/**
 * 021Fixes / 01 — the owner does not review Nova's notes; these checks do.
 * A note may only quote labels that exist on screen, name features, switches
 * and setup checks that exist, and leave plans and prices to the code.
 */
const notes = loadNotes();

function jsxSources(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) jsxSources(p, out);
    else if (/\.(jsx|js)$/.test(name)) out.push(readFileSync(p, 'utf8'));
  }
  return out;
}
const screens = jsxSources(fileURLToPath(new URL('../../../src', import.meta.url))).join('\n');
const text = (n) => [n.title, n.summary, ...n.steps, ...n.rules, ...n.limits, ...n.errors.flatMap((e) => [e.symptom, e.fix]), ...n.faqs.flatMap((f) => [f.q, f.a])].join('\n');

describe('Nova notes match the app', () => {
  // Labels live in .jsx and in small .js word lists (e.g. STATUS_LABELS).
  it('quotes only labels that are on a screen', () => {
    for (const n of notes) for (const label of n.uiLabels) expect(screens.includes(label), `${n.id}: "${label}"`).toBe(true);
  });
  it('names real features, switches, setup checks and tabs', () => {
    const tabs = new Set([...DASHBOARD_TABS.map((t) => t.id), 'billing', 'general']);
    for (const n of notes) {
      expect(tabs.has(n.tab), `${n.id} tab ${n.tab}`).toBe(true);
      if (n.planFeature !== null) expect(FEATURE_KEYS, n.id).toContain(n.planFeature);
      for (const f of n.flags) expect(Object.keys(DEFAULT_FLAGS), `${n.id} flag ${f}`).toContain(f);
      for (const s of n.setup) expect(Object.keys(SETUP_CHECKS), `${n.id} setup ${s}`).toContain(s);
    }
  });
  it('leaves prices to the code (they change on superadmin)', () => {
    for (const n of notes) expect(text(n), n.id).not.toMatch(/\bKES\s?[\d,]+|\bKsh\.?\s?\d/i);
  });
  it('never tells a teacher about the superadmin page or the owner console (owner, 2026-12-10)', () => {
    for (const n of notes) {
      const all = [text(n), n.route, ...n.aliases, ...n.keywords, ...n.uiLabels].join(' ');
      expect(all, n.id).not.toMatch(FORBIDDEN_TOPICS);
    }
  });
  it('lets the code decide plans: a note that names a plan has a plan feature', () => {
    for (const n of notes) {
      if (/\b(Bronze|Silver|Gold)\b/.test(text(n))) expect(n.planFeature, `${n.id} names a plan`).not.toBe(null);
    }
  });
});
