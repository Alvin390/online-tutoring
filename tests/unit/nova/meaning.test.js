// @vitest-environment node
import { describe, it, expect, beforeEach } from 'vitest';
import { meaningCandidates, MEANING_FLOOR, NOVA_EMBED_MODEL, resetMeaningCache } from '../../../api/_lib/nova/meaning.js';

/**
 * 021Fixes / 04 (owner, 2026-12-10): when no keyword matches, bge-m3 finds
 * the notes nearest in meaning. It only offers them as chips, never answers.
 */
const index = { ids: ['a', 'b', 'c', 'd'], notes: { a: {}, b: {}, c: {}, d: { billing: true } }, embed: { hash: 'h1', texts: ['A', 'B', 'C', 'D'] } };
// Vectors: the question is [1,0]; a is close, b near the floor, c far, d close.
const VEC = { Q: [1, 0], A: [0.9, 0.1], B: [0.5, 0.8660254], C: [0, 1], D: [0.95, 0.05] };
function fakeAi(log = []) {
  return { run: async (model, input) => { log.push({ model, n: input.text.length }); return { shape: [input.text.length, 2], data: input.text.map((t) => VEC[t] ?? VEC.Q) }; } };
}

beforeEach(() => resetMeaningCache());

describe('meaningCandidates', () => {
  it('embeds the notes once per index hash, then the question only', async () => {
    const log = [];
    const ai = fakeAi(log);
    const first = await meaningCandidates(ai, 'Q', index);
    expect(first.notes.map((n) => n.id)).toEqual(['d', 'a', 'b']);
    await meaningCandidates(ai, 'Q', index);
    expect(log).toEqual([{ model: NOVA_EMBED_MODEL, n: 5 }, { model: NOVA_EMBED_MODEL, n: 1 }]);
    await meaningCandidates(ai, 'Q', { ...index, embed: { ...index.embed, hash: 'h2' } });
    expect(log[2].n).toBe(5);
  });
  it('keeps only notes at or above the floor, at most 3', async () => {
    const r = await meaningCandidates(fakeAi(), 'Q', index, { floor: 0.6 });
    expect(r.notes.map((n) => n.id)).toEqual(['d', 'a']);
    expect(MEANING_FLOOR).toBe(0.48);
  });
  it('offers billing notes only when the school is locked', async () => {
    const r = await meaningCandidates(fakeAi(), 'Q', index, { billingOnly: true });
    expect(r.notes.map((n) => n.id)).toEqual(['d']);
  });
  it('gives the first call (every note) a longer timeout than a question alone', async () => {
    const slow = { run: (m, input) => new Promise((ok) => setTimeout(() => ok({ data: input.text.map((t) => VEC[t] ?? VEC.Q) }), 60)) };
    expect((await meaningCandidates(slow, 'Q', index, { timeoutMs: 20, coldTimeoutMs: 500 })).notes.length).toBeGreaterThan(0);
    expect(await meaningCandidates(slow, 'Q', index, { timeoutMs: 20, coldTimeoutMs: 500 })).toEqual({ notes: [], neurons: 0 });
  });
  it('gives nothing, never an error, on a failure or a timeout', async () => {
    expect(await meaningCandidates({ run: async () => { throw new Error('5028: retired'); } }, 'Q', index)).toEqual({ notes: [], neurons: 0 });
    expect(await meaningCandidates({ run: () => new Promise(() => {}) }, 'Q', index, { timeoutMs: 20, coldTimeoutMs: 20 })).toEqual({ notes: [], neurons: 0 });
    expect(await meaningCandidates({ run: async () => ({ data: [] }) }, 'Q', index)).toEqual({ notes: [], neurons: 0 });
    expect(await meaningCandidates(null, 'Q', index)).toEqual({ notes: [], neurons: 0 });
  });
});
