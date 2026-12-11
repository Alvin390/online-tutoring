/**
 * Nova's learned wordings — 021Fixes / 08 (layer 1).
 *
 * Each school keeps the wordings its teachers used before picking a "Did you
 * mean…" chip, with a salted hash per teacher. Every night the console merges
 * them: a (wording, note) pair is adopted for EVERY school once 3 different
 * teachers, across any schools, chose that note for it (owner: "3
 * teachers"). A learned wording is only a pointer to a note, never words of
 * its own.
 *
 * Not adopted: a wording two notes both qualify for (listed for Claude
 * instead), one the owner removed, and anything from a demo school (that is
 * the owner demoing, one person).
 */
export const MAX_LEARNED = 500;
export const TEACHERS_NEEDED = 3;
const KEY_ADOPTED = 'nova:learn:adopted';
const KEY_BLOCKED = 'nova:learn:blocked';

const pairKey = (phrase, noteId) => `${phrase}|${noteId}`;

/**
 * @param candidates [{ schoolId, phrase, noteId, teachers: string[], lastAt }]
 * @returns {{ learnedWords: { phrase, noteId }[], conflicts: { phrase, noteIds }[] }}
 */
export function adoptPhrases(candidates, { blocked = [], demoSchools = [] } = {}) {
  const demo = new Set(demoSchools);
  const no = new Set(blocked);
  const pairs = new Map();
  for (const c of candidates) {
    if (demo.has(c.schoolId) || !c.phrase || !c.noteId) continue;
    const key = pairKey(c.phrase, c.noteId);
    const p = pairs.get(key) ?? { phrase: c.phrase, noteId: c.noteId, teachers: new Set(), lastAt: 0 };
    // Hashes are salted per school, so the same person in two schools would
    // count twice; teachers rarely span schools, and 3 is still 3 choices.
    for (const t of c.teachers ?? []) p.teachers.add(`${c.schoolId}:${t}`);
    p.lastAt = Math.max(p.lastAt, Number(c.lastAt) || 0);
    pairs.set(key, p);
  }
  const qualified = [...pairs.entries()].filter(([key, p]) => p.teachers.size >= TEACHERS_NEEDED && !no.has(key)).map(([, p]) => p);
  const notesFor = new Map();
  for (const p of qualified) notesFor.set(p.phrase, [...(notesFor.get(p.phrase) ?? []), p.noteId]);
  const conflicts = [...notesFor].filter(([, ids]) => ids.length > 1).map(([phrase, ids]) => ({ phrase, noteIds: [...ids].sort() }));
  const clash = new Set(conflicts.map((c) => c.phrase));
  const learnedWords = qualified.filter((p) => !clash.has(p.phrase))
    .sort((a, b) => b.lastAt - a.lastAt || a.phrase.localeCompare(b.phrase))
    .slice(0, MAX_LEARNED)
    .map(({ phrase, noteId }) => ({ phrase, noteId }));
  return { learnedWords, conflicts };
}

export async function readBlocked(kv) {
  const list = await kv.get(KEY_BLOCKED, 'json');
  return Array.isArray(list) ? list : [];
}

export async function readAdopted(kv) {
  const a = await kv.get(KEY_ADOPTED, 'json');
  return { learnedWords: Array.isArray(a?.learnedWords) ? a.learnedWords : [], conflicts: Array.isArray(a?.conflicts) ? a.conflicts : [], at: a?.at ?? null };
}

/** At night, from every school's collect answer. */
export async function adoptFromSchools(kv, rows, now) {
  const candidates = [];
  const demoSchools = [];
  for (const { schoolId, body } of rows) {
    if (body?.demo === true) demoSchools.push(schoolId);
    for (const p of Array.isArray(body?.phrases) ? body.phrases : []) candidates.push({ schoolId, ...p });
  }
  const adopted = adoptPhrases(candidates, { blocked: await readBlocked(kv), demoSchools });
  await kv.put(KEY_ADOPTED, JSON.stringify({ ...adopted, at: now }));
  return adopted;
}

/** The owner's Remove: never adopted again; the schools drop it at the next 03:00. */
export async function removeLearned(kv, { phrase, noteId }) {
  const key = pairKey(String(phrase ?? ''), String(noteId ?? ''));
  const blocked = await readBlocked(kv);
  if (!blocked.includes(key)) await kv.put(KEY_BLOCKED, JSON.stringify([...blocked, key].slice(-2000)));
  const a = await readAdopted(kv);
  const learnedWords = a.learnedWords.filter((w) => pairKey(w.phrase, w.noteId) !== key);
  await kv.put(KEY_ADOPTED, JSON.stringify({ ...a, learnedWords }));
  return { ok: true, learnedWords };
}
