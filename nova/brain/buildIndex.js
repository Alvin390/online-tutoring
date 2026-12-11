import { normalizeWith, wordMaps } from './text.js';

/**
 * Builds the index the Worker loads — 021Fixes / 01. Pure: notes + words in,
 * a JSON-ready object out. Run through `npm run nova:index`; the result is
 * committed (nova/brain/index.generated.json) and a test fails when it is stale.
 *
 * Scoring is BM25 with the per-term weights worked out here, so a question
 * costs the Worker a few map lookups: field weights title ×3, aliases ×3,
 * keywords ×2, FAQ questions ×2, on-screen labels ×1, summary ×1.
 */
export const FIELD_WEIGHTS = { title: 3, aliases: 3, keywords: 2, faqs: 2, uiLabels: 1, summary: 1 };
const K1 = 1.2;
const B = 0.5;

/** What the Worker needs of a note to answer (no aliases, keywords or labels). */
const RUNTIME_FIELDS = ['id', 'title', 'tab', 'route', 'planFeature', 'flags', 'setup', 'billing', 'summary', 'steps', 'rules', 'limits', 'errors', 'faqs', 'related', 'tours'];

function fieldTexts(note) {
  return {
    title: [note.title],
    aliases: note.aliases,
    keywords: note.keywords,
    faqs: note.faqs.map((f) => f.q),
    uiLabels: note.uiLabels,
    summary: [note.summary],
  };
}

const round = (x) => Math.round(x * 1000) / 1000;

export function buildIndex(notes, words) {
  const ids = notes.map((n) => n.id);
  const tf = notes.map((note) => {
    const counts = new Map();
    for (const [field, texts] of Object.entries(fieldTexts(note))) {
      for (const t of texts) {
        for (const term of normalizeWith(t, words)) counts.set(term, (counts.get(term) ?? 0) + FIELD_WEIGHTS[field]);
      }
    }
    return counts;
  });
  const lengths = tf.map((c) => [...c.values()].reduce((a, b) => a + b, 0));
  const avg = lengths.reduce((a, b) => a + b, 0) / Math.max(1, lengths.length);
  const df = new Map();
  for (const counts of tf) for (const term of counts.keys()) df.set(term, (df.get(term) ?? 0) + 1);

  const N = notes.length;
  const terms = {};
  for (const term of [...df.keys()].sort()) {
    const idf = Math.log(1 + (N - df.get(term) + 0.5) / (df.get(term) + 0.5));
    const postings = [];
    tf.forEach((counts, i) => {
      const f = counts.get(term);
      if (!f) return;
      const w = (idf * f * (K1 + 1)) / (f + K1 * (1 - B + (B * lengths[i]) / avg));
      postings.push([i, round(w)]);
    });
    terms[term] = postings;
  }

  // 021Fixes / 02: an alias of two or more index words is also kept whole, so
  // a question holding all of them lifts its note (retrieve.js ALIAS_BONUS),
  // the same way a learned wording does.
  const phrases = [];
  notes.forEach((note, i) => {
    const seen = new Set();
    for (const alias of note.aliases) {
      const tokens = [...new Set(normalizeWith(alias, words))];
      const key = [...tokens].sort().join(' ');
      if (tokens.length >= 2 && !seen.has(key)) { seen.add(key); phrases.push([i, tokens]); }
    }
  });

  // 021Fixes / 04: what the meaning fallback embeds, exactly as measured in
  // phase 00, and a hash of it all to key the Worker's vector cache.
  const texts = notes.map((n) => [n.title, n.summary, ...n.aliases, ...n.faqs.map((f) => f.q)].join('. '));
  const embed = { hash: fnv1a(JSON.stringify(texts)), texts };

  const maps = wordMaps(words);
  return {
    v: 1,
    ids,
    notes: Object.fromEntries(notes.map((n) => [n.id, Object.fromEntries(RUNTIME_FIELDS.map((f) => [f, n[f]]))])),
    terms,
    phrases,
    embed,
    words: { synonyms: words.synonyms, swahili: words.swahili, stop: words.stop },
    // Spellings a misspelling may be corrected to: index words plus the raw
    // synonym and Swahili words (before they are mapped).
    surface: [...new Set([...Object.keys(terms), ...maps.surface])].sort(),
  };
}

/** FNV-1a, 32 bits, as 8 hex digits: a cache key, not security. */
function fnv1a(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}
