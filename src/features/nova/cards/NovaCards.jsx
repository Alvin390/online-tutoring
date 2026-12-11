import { Link } from 'react-router-dom';
import { restoreTokens } from '../roster/redact';
import { StudentReply, CountReply } from './StudentCards';

/**
 * One card per NovaReply type — 021Fixes / 05. Everything comes from
 * structured fields; `text` is always rendered as plain text, never HTML and
 * never a link. The wording is the server's (api/_lib/nova/answer.js); cards
 * add only structure: steps, chips, the plan line and buttons.
 */
const PLAN_NAMES = { bronze: 'Bronze', silver: 'Silver', gold: 'Gold' };

/** "3:00 am", Nairobi time. */
export function nairobiTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Africa/Nairobi' })
    .format(d).replace(/\s?(am|pm)$/i, (m) => ` ${m.trim().toLowerCase()}`);
}

const kes = (n) => `KES ${Number(n).toLocaleString('en-US')}`;

function Text({ children }) {
  return <p className="nova-text">{children}</p>;
}

function Chips({ items, onChoose, label }) {
  if (!items.length) return null;
  return (
    <div className="nova-chips" role="group" aria-label={label}>
      {items.map((item) => (
        <button key={item.key} type="button" className="nova-chip" onClick={() => onChoose(item)}>
          {item.label}
        </button>
      ))}
    </div>
  );
}

function Feedback({ onFeedback }) {
  if (!onFeedback) return null;
  return (
    <div className="nova-feedback">
      <button type="button" className="nova-icon-btn" aria-label="Helpful" onClick={() => onFeedback('up')}><i className="bi bi-hand-thumbs-up" aria-hidden="true" /></button>
      <button type="button" className="nova-icon-btn" aria-label="Not helpful" onClick={() => onFeedback('down')}><i className="bi bi-hand-thumbs-down" aria-hidden="true" /></button>
      <button type="button" className="nova-link-btn" onClick={() => onFeedback('mismatch')}>Doesn&apos;t match my screen</button>
    </div>
  );
}

export function NovaReplyCard({ reply, map = null, ctx = null, starters = [], onAsk, onPick, onNone, onHelp, onFeedback }) {
  const notes = Array.isArray(reply?.notes) ? reply.notes : [];
  const steps = Array.isArray(reply?.steps) ? reply.steps : [];
  const resting = reply?.cooldown && reply?.quota?.resetsAt ? nairobiTime(reply.quota.resetsAt) : null;
  const gated = notes.find((n) => n.availability === 'locked_plan' && n.requiredPlan);
  const answered = ['steps', 'answer'].includes(reply?.type);

  return (
    <div className={`nova-card nova-card-${reply?.type ?? 'answer'}`}>
      {resting && <p className="nova-resting">Nova is resting until {resting}. Here&apos;s what I have written down.</p>}
      {/* Tokens ([S1]) read back as the words the teacher typed. */}
      <Text>{restoreTokens(reply?.text ?? '', map)}</Text>
      {reply?.type === 'student' && <StudentReply reply={reply} map={map} ctx={ctx} />}
      {reply?.type === 'count' && <CountReply reply={reply} />}
      {steps.length > 0 && (
        <ol className="nova-steps">
          {steps.map((s, i) => <li key={i}>{s}</li>)}
        </ol>
      )}
      {gated && (
        <div className="nova-plan">
          <span>On {PLAN_NAMES[gated.requiredPlan] ?? gated.requiredPlan}{Number.isFinite(gated.priceKes) ? ` · ${kes(gated.priceKes)} a month` : ''}</span>
          <Link to="/billing" className="nova-link">See plans</Link>
        </div>
      )}
      {reply?.starters === 'billing' && reply?.type !== 'locked' && <Link to="/billing" className="nova-link">Go to Billing</Link>}
      {reply?.type === 'locked' && !gated && <Link to="/billing" className="nova-link">Go to Billing</Link>}
      {reply?.type === 'clarify' && (
        <>
          <Chips
            label="Did you mean"
            items={notes.map((n) => ({ key: n.id, label: n.title, id: n.id }))}
            onChoose={(item) => onPick(item.id, item.label)}
          />
          <button type="button" className="nova-chip nova-chip-quiet" onClick={onNone}>None of these</button>
        </>
      )}
      {reply?.type === 'gap' && (
        <>
          {notes.length > 0 && (
            <Chips label="Maybe one of these" items={notes.map((n) => ({ key: n.id, label: n.title, id: n.id }))} onChoose={(item) => onPick(item.id, item.label)} />
          )}
          <div className="nova-actions">
            <button type="button" className="btn btn-sm btn-outline-primary" onClick={() => onHelp('bug')}>Report a problem</button>
            <button type="button" className="btn btn-sm btn-outline-primary" onClick={() => onHelp('feature')}>Request a feature</button>
          </div>
        </>
      )}
      {['greeting', 'about'].includes(reply?.type) && (
        <Chips label="Try asking" items={starters.map((q) => ({ key: q, label: q }))} onChoose={(item) => onAsk(item.label)} />
      )}
      {answered && <Feedback onFeedback={onFeedback} />}
    </div>
  );
}
