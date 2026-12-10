// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { loadNotes } from '../../../nova/brain/load.node.js';
import { FEATURE_KEYS } from '../../../api/_lib/plans.js';
import { DEFAULT_FLAGS } from '../../../src/shared/config/flags.js';
import { DASHBOARD_TABS } from '../../../src/features/dashboard/nav/dashboardTabs.js';

/**
 * 021Fixes: every dashboard tab, plan feature and live switch has a Nova note.
 * A new feature that ships without its note fails here (owner, 2026-12-10).
 * Off until 021Fixes / 03 finishes the first full set of notes; on for good after.
 */
const RETIRED_FEATURES = ['whatsappCampaigns'];
// Switches that are plumbing, not something a teacher asks about.
const INTERNAL_FLAGS = ['auth.roles', 'auth.studentIdentity', 'auth.legacyStudentRead', 'billing.enabled', 'sessions.teacherDefined', 'whatsapp.broadcast', 'whatsapp.advanced'];
const notes = loadNotes();

describe.skip('Nova knows every part of the app (on from 021Fixes / 03)', () => {
  it('has a note for every dashboard tab', () => {
    for (const t of DASHBOARD_TABS) expect(notes.some((n) => n.tab === t.id), t.id).toBe(true);
  });
  it('has a note for every plan feature', () => {
    for (const k of FEATURE_KEYS.filter((k) => !RETIRED_FEATURES.includes(k))) expect(notes.some((n) => n.planFeature === k), k).toBe(true);
  });
  it('has a note for every switch a teacher can notice', () => {
    for (const f of Object.keys(DEFAULT_FLAGS).filter((f) => !INTERNAL_FLAGS.includes(f))) expect(notes.some((n) => n.flags.includes(f)), f).toBe(true);
  });
});
