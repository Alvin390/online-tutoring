import { z } from 'zod';

/**
 * The shape of a Nova note — 021Fixes / 01. One note per feature, written from
 * the code (see plan phase 02's method). `.strict()`: an unknown field fails,
 * so a typo cannot silently drop a fact. What the fields must agree with in the
 * app (tabs, plan features, switches, labels on screen) is checked by
 * tests/unit/nova/brainTruth.test.js.
 */
const id = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
const line = z.string().trim().min(1).max(400);

export const FeatureNote = z
  .object({
    id,
    title: z.string().trim().min(3).max(80),
    /** A DASHBOARD_TABS id, 'billing' or 'general'. */
    tab: z.string().regex(/^[a-z]+$/),
    route: z.string().startsWith('/'),
    /** A FEATURE_KEYS key, or null when every plan has it. */
    planFeature: z.string().nullable(),
    /** Switches that must be on (DEFAULT_FLAGS keys). */
    flags: z.array(z.string()),
    /** SETUP_CHECKS ids that must pass. */
    setup: z.array(z.string()),
    /** Answerable while the school is locked (billing questions). */
    billing: z.boolean(),
    summary: z.string().trim().min(10).max(280),
    steps: z.array(line).max(12),
    rules: z.array(line),
    limits: z.array(line),
    errors: z.array(z.object({ symptom: line, fix: line }).strict()),
    faqs: z.array(z.object({ q: line, a: line }).strict()),
    aliases: z.array(z.string().trim().min(2).max(80)),
    keywords: z.array(z.string().trim().min(2).max(40)),
    related: z.array(id),
    tours: z.array(id),
    /** Exact strings on screen; each must occur in src/**\/*.jsx. */
    uiLabels: z.array(z.string().min(2)),
    /** The commit whose code the note was checked against. */
    verifiedAt: z.string().regex(/^[0-9a-f]{7,40}$/),
  })
  .strict();

export const WordsFile = z
  .object({
    /** canonical word → words that mean the same here. */
    synonyms: z.record(z.string(), z.array(z.string())),
    /** Swahili (or Sheng) word → English word(s). */
    swahili: z.record(z.string(), z.string()),
    stop: z.array(z.string()),
  })
  .strict();
