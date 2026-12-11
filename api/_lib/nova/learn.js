import { withoutGreeting } from './smallTalk.js';
import { stripTokens } from './studentIntent.js';
import { normalize } from './retrieve.js';
import { pointsBack } from './answer.js';

/**
 * Layer 1 of Nova's learning — 021Fixes / 08. When a teacher picks a "Did
 * you mean…" chip, the wording they used is kept as a candidate for that
 * note; the console adopts it for every school once 3 different teachers
 * chose the same note for it. A learned wording only points retrieval at a
 * note: it can change which note answers, never what the note says.
 */
export const PHRASE_CHARS = 80;

/**
 * The wording as stored: student tokens, greetings, digits and filler gone,
 * misspellings corrected (the same normal form retrieval reads questions
 * in), at most 80 characters on a word boundary. Null when nothing is left,
 * or when the turn only makes sense after the previous answer ("and how do I
 * undo it?").
 */
export function learnedPhrase(question) {
  const text = stripTokens(String(question ?? '')).trim();
  const topic = (withoutGreeting(text) || text).trim();
  if (!topic || pointsBack(topic)) return null;
  let phrase = '';
  for (const w of normalize(topic)) {
    const next = phrase ? `${phrase} ${w}` : w;
    if (next.length > PHRASE_CHARS) break;
    phrase = next;
  }
  return phrase || null;
}
