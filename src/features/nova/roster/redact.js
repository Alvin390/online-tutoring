import { normalize } from '@features/dashboard/search/studentSearch';
import { STOP_NAMES, NEVER_NAMES } from './redactStopNames';

/**
 * Names and phone numbers out, [S1] tokens in — 021Fixes / 06.
 *
 * Every question leaves the browser through redactTurns: the whole
 * conversation (earlier turns too) is redacted with ONE map, so a student
 * keeps one token across turns. The map stays in the browser; the cards read
 * it to find the students again. What this can't catch (a misspelt name)
 * reaches the model as typed, which the owner allows; records never do.
 */
const MAX_WORDS = 4;
const indexCache = new WeakMap();

/** phrase → Set(record keys), built once per roster snapshot. */
function nameIndex(records) {
  const cached = indexCache.get(records);
  if (cached) return cached;
  const map = new Map();
  const add = (phrase, key) => {
    if (!phrase) return;
    if (!map.has(phrase)) map.set(phrase, new Set());
    map.get(phrase).add(key);
  };
  for (const r of records) {
    const words = r.nameTokens ?? [];
    if (words.length && words.length <= MAX_WORDS) add(words.join(' '), r.key);
    words.forEach((w, i) => {
      if (w.length >= 3 && !NEVER_NAMES.has(w)) add(w, r.key);
      if (i > 0) add(`${words[i - 1]} ${w}`, r.key);
    });
  }
  indexCache.set(records, map);
  return map;
}

const PHONE = /\+?\d[\d -]{7,16}\d/g;
const WORD = /\p{L}[\p{L}'’-]*/gu;
const isCapital = (w) => w[0] !== w[0].toLowerCase();
const sentenceStart = (text, at) => {
  const before = text.slice(0, at).trimEnd();
  return before === '' || /[.!?]$/.test(before);
};

function makeTokens() {
  const map = {};
  const byId = new Map();
  return {
    map,
    // One token per way of naming: the same students AND the same words, so
    // a reply always reads back in the teacher's own words.
    token(who, typed, keys) {
      const id = `${who}#${normalize(typed)}`;
      if (!byId.has(id)) {
        const t = `S${byId.size + 1}`;
        byId.set(id, t);
        map[t] = { typed, keys };
      }
      return `[${byId.get(id)}]`;
    },
  };
}

function redactPhones(text, records, tokens) {
  return text.replace(PHONE, (m) => {
    const digits = m.replace(/\D/g, '');
    if (digits.length < 9 || digits.length > 12) return m;
    const last9 = digits.slice(-9);
    const keys = records.filter((r) => r.phones?.some((p) => p.endsWith(last9))).map((r) => r.key).sort();
    return tokens.token(keys.length ? `k:${keys.join('|')}` : `p:${last9}`, m.trim(), keys);
  });
}

// "Achieng's" is Achieng: the ending stays outside the token ("[S1]'s").
const POSSESSIVE = /['’]s?$/i;

function redactNames(text, lookup, tokens) {
  const words = [...text.matchAll(WORD)].map((m) => {
    const core = m[0].replace(POSSESSIVE, '');
    return { text: core, start: m.index, end: m.index + m[0].length, coreEnd: m.index + core.length };
  });
  const out = [];
  let at = 0;
  for (let i = 0; i < words.length;) {
    let hit = null;
    for (let len = Math.min(MAX_WORDS, words.length - i); len >= 1 && !hit; len -= 1) {
      const span = words.slice(i, i + len);
      // A phrase is words with only spaces between them.
      if (span.some((w, j) => j > 0 && text.slice(span[j - 1].end, w.start).trim() !== '')) continue;
      const phrase = normalize(span.map((w) => w.text).join(' '));
      const keys = lookup(phrase);
      if (!keys) continue;
      if (len === 1) {
        const w = span[0].text;
        if (w.length < 3 || NEVER_NAMES.has(phrase)) continue;
        if (STOP_NAMES.has(phrase) && !(isCapital(w) && !sentenceStart(text, span[0].start))) continue;
      }
      hit = { span, keys: [...keys].sort() };
    }
    if (!hit) { i += 1; continue; }
    const { span, keys } = hit;
    const start = span[0].start;
    const end = span.at(-1).coreEnd;
    out.push(text.slice(at, start), tokens.token(`k:${keys.join('|')}`, text.slice(start, end), keys));
    at = end;
    i += span.length;
  }
  out.push(text.slice(at));
  return out.join('');
}

/**
 * @param turns [{ role, text }] the conversation as the teacher sees it
 * @param records rosterRecords(roster).all, or [] off the dashboard
 * @param extras [{ typed, keys }] names already met in this chat (the stored
 *   maps), so a follow-up asked away from the dashboard still goes out
 *   without them
 * @returns {{ turns, map }} map: { S1: { typed, keys: [recordKey] } }
 */
export function redactTurns(turns, records, extras = []) {
  const tokens = makeTokens();
  const index = nameIndex(records ?? []);
  const known = new Map();
  for (const e of extras) {
    const phrase = normalize(String(e?.typed ?? '').replace(POSSESSIVE, ''));
    if (/[a-z]/.test(phrase) && !known.has(phrase)) known.set(phrase, new Set(e.keys ?? []));
  }
  const lookup = (phrase) => index.get(phrase) ?? known.get(phrase);
  const list = records ?? [];
  return {
    turns: turns.map((t) => ({ ...t, text: redactNames(redactPhones(String(t.text ?? ''), list, tokens), lookup, tokens) })),
    map: tokens.map,
  };
}

/** Tokens back to the words the teacher typed (unknown tokens stay). */
export function restoreTokens(text, map) {
  return String(text ?? '').replace(/\[S(\d{1,2})\]/g, (m, n) => map?.[`S${n}`]?.typed ?? m);
}
