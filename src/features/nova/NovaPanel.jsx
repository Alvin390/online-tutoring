import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { sendNovaFeedback } from '@services/api/nova';
import { prefillDraft } from '@features/reports/utils/reportDraft';
import { useNovaChat } from './useNovaChat';
import { NovaReplyCard, nairobiTime } from './cards/NovaCards';
import NovaWelcome, { welcomed } from './NovaWelcome';
import { suggestionsFor } from './suggestions';
import './nova.css';

/** The line under the chat, and the header status, for each kind of failure. */
const FAILURE_TEXT = {
  network: { status: "Can't reach Nova", line: "Can't reach Nova right now. Check your connection.", retry: true },
  busy: { status: 'Busy', line: 'Nova is busy for a moment. Try again in a minute.', retry: true },
  off: { status: 'Switched off', line: 'Nova has been switched off for your school.', retry: false },
  error: { status: 'Something went wrong', line: "Nova couldn't answer that just now.", retry: true },
};

const HelpFeedbackModal = lazy(() => import('@features/reports/components/HelpFeedbackModal'));

/**
 * Nova's chat window — 021Fixes / 05. Loaded only when the teacher opens it
 * (NovaLauncher). A phone-sized card on desktop that leaves the page usable;
 * a full-height sheet on phones. Listeners exist only while it is open.
 */
export default function NovaPanel({ tab, uid, plan, flags, locked, onClose }) {
  const { messages, sending, failed, quota, ask, clear } = useNovaChat({ tab, uid });
  const [draft, setDraft] = useState('');
  const [showWelcome, setShowWelcome] = useState(() => !welcomed());
  const [help, setHelp] = useState(null);
  const [thanked, setThanked] = useState({});
  const boxRef = useRef(null);
  const endRef = useRef(null);
  const panelRef = useRef(null);
  const starters = suggestionsFor(tab, { features: plan?.features ?? {}, flags, locked });

  useEffect(() => { if (!showWelcome) boxRef.current?.focus(); }, [showWelcome]);
  useEffect(() => { endRef.current?.scrollIntoView?.({ block: 'end' }); }, [messages.length, sending]);

  // Escape closes; on phones the sheet follows the keyboard (visualViewport).
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !help) onClose(); };
    document.addEventListener('keydown', onKey);
    const vv = window.visualViewport;
    const fit = () => panelRef.current?.style.setProperty('--nova-vh', `${vv.height}px`);
    vv?.addEventListener('resize', fit);
    return () => {
      document.removeEventListener('keydown', onKey);
      vv?.removeEventListener('resize', fit);
    };
  }, [onClose, help]);

  const send = async (question = draft) => {
    const text = question.trim();
    if (!text) return;
    setDraft('');
    const ok = await ask({ question: text });
    if (!ok) setDraft(text);
  };

  const feedback = (m, kind) => {
    setThanked((t) => ({ ...t, [m.id]: true }));
    sendNovaFeedback({
      kind,
      noteIds: (m.reply.notes ?? []).map((n) => n.id).slice(0, 3),
      tab,
      intent: m.reply.intent ?? 'unknown',
      // The question as it was sent: names and numbers already tokens.
      ...(kind === 'mismatch' ? { question: m.asked ?? m.question } : {}),
    }).catch(() => {});
  };

  const openHelp = (m, kind) => {
    prefillDraft(kind, `I asked Nova: "${m.question ?? ''}"`);
    setHelp(kind);
  };

  const resting = quota?.left === 0 && quota?.resetsAt ? nairobiTime(quota.resetsAt) : null;
  const problem = failed ? FAILURE_TEXT[failed.kind] : null;
  const status = problem ? problem.status : resting ? `Resting until ${resting}` : 'Ready';

  return (
    <div className="nova-panel" role="dialog" aria-label="Nova, your assistant" ref={panelRef}>
      <header className="nova-head">
        <img src="/nova/nova-64.webp" alt="" width="36" height="36" className="nova-head-avatar" />
        <div className="nova-head-text">
          <strong>Nova</strong>
          <span className="nova-head-sub">AI assistant: may make mistakes · <span className={failed ? 'text-danger' : ''}>{status}</span></span>
        </div>
        <button type="button" className="nova-icon-btn" onClick={clear} aria-label="New chat" title="New chat"><i className="bi bi-pencil-square" aria-hidden="true" /></button>
        <button type="button" className="nova-icon-btn" onClick={onClose} aria-label="Close Nova" title="Close"><i className="bi bi-x-lg" aria-hidden="true" /></button>
      </header>

      <div className="nova-body" aria-live="polite">
        {showWelcome ? (
          <NovaWelcome plan={plan} flags={flags} onDone={() => setShowWelcome(false)} />
        ) : (
          <>
            {messages.length === 0 && (
              <div className="nova-empty">
                <p>Ask me how to do anything on this dashboard.</p>
                <div className="nova-chips" role="group" aria-label="Try asking">
                  {starters.map((q) => <button key={q} type="button" className="nova-chip" onClick={() => send(q)}>{q}</button>)}
                </div>
              </div>
            )}
            {messages.map((m) => (m.role === 'teacher' ? (
              <div key={m.id} className="nova-bubble nova-bubble-teacher">{m.text}</div>
            ) : (
              <div key={m.id} className="nova-bubble nova-bubble-nova">
                <NovaReplyCard
                  reply={m.reply}
                  map={m.map}
                  ctx={{ plan, flags }}
                  starters={m.reply?.starters === 'billing' ? suggestionsFor('billing') : starters}
                  onAsk={(q) => send(q)}
                  onPick={(noteId, title) => ask({ question: m.question, shown: title, pick: noteId })}
                  onNone={() => ask({ question: m.question, shown: 'None of these', none: true })}
                  onHelp={(kind) => openHelp(m, kind)}
                  onFeedback={thanked[m.id] ? null : (kind) => feedback(m, kind)}
                />
                {thanked[m.id] && <p className="nova-thanks">Thanks, noted.</p>}
              </div>
            )))}
            {sending && <div className="nova-bubble nova-bubble-nova nova-typing" aria-label="Nova is typing"><span /><span /><span /></div>}
            <div ref={endRef} />
          </>
        )}
      </div>

      {quota?.low && quota.left > 0 && quota.resetsAt && (
        <p className="nova-quota">About {quota.left} questions left today, then I&apos;ll rest until {nairobiTime(quota.resetsAt)}.</p>
      )}
      {problem && (
        <p className="nova-error" role="alert">
          {problem.line}{' '}
          {problem.retry && failed.text && (
            <button type="button" className="nova-link-btn" onClick={() => send(failed.text)}>Try again</button>
          )}
        </p>
      )}

      {!showWelcome && (
        <form className="nova-composer" onSubmit={(e) => { e.preventDefault(); send(); }}>
          <textarea
            ref={boxRef}
            aria-label="Message Nova"
            placeholder="Ask Nova…"
            rows={1}
            maxLength={600}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
            }}
          />
          <button type="submit" className="nova-send" aria-label="Send" disabled={sending || !draft.trim() || failed?.kind === 'off'}>
            <i className="bi bi-send-fill" aria-hidden="true" />
          </button>
        </form>
      )}

      {help && (
        <Suspense fallback={null}>
          <HelpFeedbackModal onClose={() => setHelp(null)} />
        </Suspense>
      )}
    </div>
  );
}
