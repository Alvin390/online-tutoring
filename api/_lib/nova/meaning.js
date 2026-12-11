/**
 * The meaning fallback — 021Fixes / 04 (owner, 2026-12-10; feasibility.md).
 * Teachers won't always use the brain's words. When no keyword matches, the
 * question is embedded with bge-m3 and compared with each note's meaning
 * text (built at index time, `index.embed`). It only OFFERS the nearest
 * notes as chips; it never answers by itself (measured: 19/34 right first,
 * 28/34 in the top 3, so a guess would be wrong too often).
 *
 * One AI call per question. The note vectors are cached in this isolate,
 * keyed by the index hash and the model, so the first question after a
 * deploy embeds every note in the same call and later ones only the question.
 */
import INDEX from '../../../nova/brain/index.generated.json';

export const NOVA_EMBED_MODEL = '@cf/baai/bge-m3';
// Rechecked on 33 notes (phase 03): 25/34 right chips, 0/11 off-topic.
export const MEANING_FLOOR = 0.48;
export const MEANING_TIMEOUT_MS = 3_000;
// The first call after a deploy embeds every note too (2.1 s measured with
// 34 notes): it gets longer, or the cache would never fill.
export const MEANING_COLD_TIMEOUT_MS = 8_000;
// bge-m3 reports no usage; a measured upper bound per call (phase 00).
const NEURONS_PER_CALL = 0.02;

let cache = null; // { key, vectors }

export function resetMeaningCache() { cache = null; }

/** @returns {Promise<{ notes: { id: string, score: number }[], neurons: number }>} */
export async function meaningCandidates(ai, question, index = INDEX, { model = NOVA_EMBED_MODEL, floor = MEANING_FLOOR, billingOnly = false, timeoutMs = MEANING_TIMEOUT_MS, coldTimeoutMs = MEANING_COLD_TIMEOUT_MS, limit = 3 } = {}) {
  const none = { notes: [], neurons: 0 };
  if (typeof ai?.run !== 'function' || !index?.embed?.texts?.length || !String(question ?? '').trim()) return none;
  const key = `${index.embed.hash}|${model}`;
  const haveNotes = cache?.key === key;
  const text = haveNotes ? [question] : [question, ...index.embed.texts];
  let timer;
  let result;
  try {
    result = await Promise.race([
      ai.run(model, { text }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), haveNotes ? timeoutMs : Math.max(timeoutMs, coldTimeoutMs)); }),
    ]);
  } catch {
    return none;
  } finally {
    clearTimeout(timer);
  }
  const data = result?.data;
  if (!Array.isArray(data) || data.length !== text.length) return none;
  if (!haveNotes) cache = { key, vectors: data.slice(1) };
  const q = data[0];
  const notes = index.ids
    .map((id, i) => ({ id, score: round(cosine(q, cache.vectors[i])) }))
    .filter(({ id, score }) => score >= floor && (!billingOnly || index.notes[id]?.billing === true))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, limit);
  return { notes, neurons: Number(result?.usage?.neurons) || NEURONS_PER_CALL };
}

function cosine(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return 0;
  let dot = 0; let na = 0; let nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

const round = (x) => Math.round(x * 1000) / 1000;
