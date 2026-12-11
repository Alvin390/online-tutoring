import { useCallback, useState } from 'react';
import { askNova } from '@services/api/nova';
import { getRoster } from './roster/rosterBridge';
import { rosterRecords } from './roster/rosterView';
import { redactTurns, restoreTokens } from './roster/redact';

/**
 * Nova's conversation — 021Fixes / 05.
 *
 * Kept in sessionStorage (the last 30 messages), so it survives moving
 * between tabs and is gone when the browser tab closes (owner 15). Each
 * question sends the last 6 turns; the server reads them as data only.
 *
 * Kept per login (021Fixes / 06): another teacher signing in on the same
 * browser tab starts with an empty chat.
 *
 * What leaves the browser is redacted (roster/redact.js): every student name
 * and phone number in the WHOLE conversation becomes a token, with one map
 * per request. Nova messages keep that map, so their text reads back in the
 * teacher's words and their cards can find the students again.
 *
 * A message: { id, role: 'teacher'|'nova', text, sent?, reply?, question?, asked?, map? }.
 * `sent` on a teacher message is what was actually asked: a chip shows its
 * title, but the server only ever sees the original question.
 * `question` on a Nova message is the teacher question it answers (for
 * "Doesn't match my screen" and for chips, which re-send the ORIGINAL
 * question with the chosen note, never the chip title).
 */
export const HISTORY_KEY = 'nova:chat:v1';
const KEEP = 30;
const SEND_TURNS = 6;

export function loadHistory(uid) {
  try {
    const stored = JSON.parse(sessionStorage.getItem(HISTORY_KEY) ?? 'null');
    if (!stored) return [];
    if (stored.uid !== uid || !Array.isArray(stored.messages)) {
      sessionStorage.removeItem(HISTORY_KEY);
      return [];
    }
    return stored.messages.slice(-KEEP);
  } catch {
    return [];
  }
}

export function saveHistory(list, uid) {
  try {
    if (list.length) sessionStorage.setItem(HISTORY_KEY, JSON.stringify({ uid, messages: list.slice(-KEEP) }));
    else sessionStorage.removeItem(HISTORY_KEY);
  } catch { /* storage blocked: the chat still works for this visit */ }
}

/** What went wrong, in the teacher's terms. */
export function failureKind(err) {
  if (err?.code === 'nova_off') return 'off';
  if (err?.code === 'nova_busy' || err?.status === 429) return 'busy';
  if (!err?.status) return 'network';
  return 'error';
}

/**
 * The roster to redact with. Off the dashboard (Billing) there is none, so
 * the last one seen on this page load is used, and every name already met
 * in the chat (the stored maps, which survive a reload) is added: the
 * conversation never goes out in clear because the dashboard closed.
 */
let lastRecords = [];
function redactionSources(history) {
  const now = rosterRecords(getRoster())?.all;
  if (now) lastRecords = now;
  const extras = history.flatMap((m) => (m.map ? Object.values(m.map) : []));
  return { records: lastRecords, extras };
}

let seq = 0;
const newId = () => `${Date.now().toString(36)}-${(seq += 1)}`;

/** The turns the server sees: teacher words, and Nova's reply text. */
export function turnsFor(history) {
  return history
    .filter((m) => m.role === 'teacher' || (m.role === 'nova' && m.reply?.text))
    .map((m) => ({ role: m.role, text: m.role === 'nova' ? restoreTokens(m.reply.text, m.map) : (m.sent ?? m.text) }))
    .slice(-SEND_TURNS);
}

export function useNovaChat({ tab, uid }) {
  const [messages, setMessages] = useState(() => loadHistory(uid));
  const [sending, setSending] = useState(false);
  // { kind: 'busy'|'off'|'network'|'error', text } after a failed question;
  // `text` is what "Try again" re-sends (none for a chip).
  const [failed, setFailed] = useState(null);
  const [quota, setQuota] = useState(null);

  const update = useCallback((fn) => {
    setMessages((prev) => {
      const next = fn(prev);
      saveHistory(next, uid);
      return next;
    });
  }, [uid]);

  /**
   * Ask a question. `shown`: what the teacher's bubble says (a chip title);
   * `question`: what is sent (the original question); `pick` / `none`: a
   * chip or "None of these".
   */
  const ask = useCallback(async ({ question, shown = question, pick = null, none = false }) => {
    const text = String(question ?? '').trim();
    if (!text || sending) return false;
    setFailed(null);
    const teacher = { id: newId(), role: 'teacher', text: shown, sent: text };
    const before = loadHistory(uid);
    const plain = [...turnsFor(before), { role: 'teacher', text: text.slice(0, 600) }].slice(-SEND_TURNS - 1);
    const sources = redactionSources(before);
    const { turns, map } = redactTurns(plain, sources.records, sources.extras);
    update((prev) => [...prev, teacher]);
    setSending(true);
    try {
      const reply = await askNova({
        messages: turns,
        page: { tab },
        ...(pick ? { pick: { noteId: pick } } : {}),
        ...(none ? { none: true } : {}),
      });
      if (reply?.quota) setQuota(reply.quota);
      update((prev) => [...prev, { id: newId(), role: 'nova', reply, question: text, asked: turns.at(-1).text, map }]);
      return true;
    } catch (err) {
      // Take the bubble back and keep the words for "Try again".
      update((prev) => prev.filter((m) => m.id !== teacher.id));
      setFailed({ kind: failureKind(err), text: pick || none ? null : text });
      return false;
    } finally {
      setSending(false);
    }
  }, [sending, tab, uid, update]);

  const clear = useCallback(() => {
    update(() => []);
    setFailed(null);
  }, [update]);

  return { messages, sending, failed, quota, ask, clear };
}
