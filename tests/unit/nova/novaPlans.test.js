// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { FEATURE_KEYS, DEFAULT_PLANS } from '../../../api/_lib/plans.js';
import { FEATURE_LABELS } from '../../../src/features/admin/planLabels.js';
import { DEFAULT_FLAGS as CLIENT_FLAGS } from '../../../src/shared/config/flags.js';
import { NEW_SCHOOL_FLAGS } from '../../../api/_lib/schoolFlags.js';

describe('Nova on the plans and switches (021Fixes / 01)', () => {
  it('Explain on every plan, Show from Silver, Do on Gold', () => {
    expect(['bronze', 'silver', 'gold'].map((p) => DEFAULT_PLANS[p].features.nova)).toEqual([true, true, true]);
    expect(['bronze', 'silver', 'gold'].map((p) => DEFAULT_PLANS[p].features.novaShow)).toEqual([false, true, true]);
    expect(['bronze', 'silver', 'gold'].map((p) => DEFAULT_PLANS[p].features.novaDo)).toEqual([false, false, true]);
  });
  it('names every plan feature on the superadmin screens', () => {
    for (const key of FEATURE_KEYS) expect(FEATURE_LABELS[key], key).toEqual(expect.any(String));
  });
  it('is off for schools that exist today and on for new schools', () => {
    expect(CLIENT_FLAGS['nova.enabled']).toBe(false);
    expect(NEW_SCHOOL_FLAGS['nova.enabled']).toBe(true);
  });
});
