// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { loadNotes } from '../../../nova/brain/load.node.js';
import { FEATURE_KEYS } from '../../../api/_lib/plans.js';
import { DEFAULT_FLAGS } from '../../../src/shared/config/flags.js';
import { DASHBOARD_TABS } from '../../../src/features/dashboard/nav/dashboardTabs.js';

/**
 * 021Fixes: every dashboard tab, plan feature and live switch has a Nova note.
 * A new feature that ships without its note fails here (owner, 2026-12-10).
 * On for good since 021Fixes / 03.
 */
const RETIRED_FEATURES = ['whatsappCampaigns'];
// Nova's tours (release B, phase 10) and actions (release C, phase 15) are not
// built yet. Each of those phases removes its key here and adds its note.
const NOT_YET_BUILT = ['novaShow', 'novaDo'];
// Switches that are plumbing, not something a teacher asks about.
const INTERNAL_FLAGS = ['auth.roles', 'auth.studentIdentity', 'auth.legacyStudentRead', 'billing.enabled', 'sessions.teacherDefined', 'whatsapp.broadcast', 'whatsapp.advanced',
  // Defined but read by nothing (021Fixes / 03): Meet links are always accepted.
  'links.googleMeet'];
const notes = loadNotes();

describe('Nova knows every part of the app (on since 021Fixes / 03)', () => {
  it('has a note for every dashboard tab', () => {
    for (const t of DASHBOARD_TABS) expect(notes.some((n) => n.tab === t.id), t.id).toBe(true);
  });
  it('has a note for every plan feature', () => {
    for (const k of FEATURE_KEYS.filter((k) => !RETIRED_FEATURES.includes(k) && !NOT_YET_BUILT.includes(k))) expect(notes.some((n) => n.planFeature === k), k).toBe(true);
  });
  it('has a note for every switch a teacher can notice', () => {
    for (const f of Object.keys(DEFAULT_FLAGS).filter((f) => !INTERNAL_FLAGS.includes(f))) expect(notes.some((n) => n.flags.includes(f)), f).toBe(true);
  });
});
