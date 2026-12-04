import { useCallback, useEffect, useState } from 'react';
import { listSharedBefore, keepShared, refuseShared } from '@services/api/mpesa';

/**
 * Shared before — 015Fixes / 07 (owner rule 11). M-Pesa messages that two or
 * more students already shared when the one-use check began. They stay
 * allowed until the teacher decides, per student: Keep, or Refuse (the
 * registration goes back to rejected and they resubmit their own payment
 * message; no strike). Read when this tab opens; nothing listens.
 */

const when = (ms) => (ms ? new Date(ms).toLocaleDateString('en-KE', { day: 'numeric', month: 'short', year: 'numeric' }) : null);
const REFUSE_WORDS = (name) => `Send ${name} back to resubmit? They will be out of class until they paste the message for their own payment and you approve it.`;

export default function SharedBefore() {
  const [codes, setCodes] = useState(null);
  const [busy, setBusy] = useState(false);
  const [working, setWorking] = useState(null);
  const [confirming, setConfirming] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      const res = await listSharedBefore();
      setCodes(res.codes ?? []);
    } catch (err) {
      setError(err?.message || 'Could not load the shared messages.');
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const decide = async (c, s, decision) => {
    const id = `${c.key}/${s.session}/${s.phone}`;
    setWorking(id);
    setError('');
    try {
      if (decision === 'keep') await keepShared(c.key, s.session, s.phone);
      else await refuseShared(c.key, s.session, s.phone);
      setConfirming(null);
      await load();
    } catch (err) {
      setError(err?.message || 'That did not work. Please try again.');
    } finally {
      setWorking(null);
    }
  };

  return (
    <div data-testid="shared-before">
      <div className="small text-muted mb-2">
        Messages already shared before the check began. They stay allowed until you decide for each student.
      </div>
      {busy && !codes && <div className="text-muted small">Loading…</div>}
      {error && <div className="alert alert-danger small py-2 mb-2" role="alert">{error}</div>}
      {codes && codes.length === 0 && <div className="text-muted small">Nothing left to review.</div>}
      {codes && codes.map((c) => (
        <div key={c.key} className="border rounded p-2 mb-2" data-testid="shared-code">
          <div className="small fw-semibold mb-1">M-Pesa code <code>{c.code}</code>, used by {c.students.length} students</div>
          <ul className="list-unstyled mb-0">
            {c.students.map((s) => {
              const id = `${c.key}/${s.session}/${s.phone}`;
              const name = s.name || 'A removed student';
              return (
                <li key={id} className="py-1 border-top" data-testid="shared-student">
                  <div className="small">
                    {name}{[s.class, s.sessionName].filter(Boolean).length ? ` (${[s.class, s.sessionName].filter(Boolean).join(', ')})` : ''}
                    {when(s.registeredAt) ? ` · registered ${when(s.registeredAt)}` : ''}
                    {s.kinds.includes('fee') ? ' · fee receipt' : ''}
                    {s.kinds.includes('stk') ? ' · Pay now' : ''}
                  </div>
                  {s.reviewed ? (
                    <div className="small text-muted">{s.reviewed === 'keep' ? 'Kept' : 'Refused'}</div>
                  ) : confirming === id ? (
                    <div className="mt-1">
                      <div className="small mb-1">{REFUSE_WORDS(name)}</div>
                      <div className="d-flex gap-2">
                        <button type="button" className="btn btn-sm btn-danger" disabled={working !== null} onClick={() => decide(c, s, 'refuse')}>
                          {working === id ? 'Working…' : 'Yes, refuse'}
                        </button>
                        <button type="button" className="btn btn-sm btn-outline-secondary" disabled={working !== null} onClick={() => setConfirming(null)}>Cancel</button>
                      </div>
                    </div>
                  ) : (
                    <div className="d-flex gap-2 mt-1">
                      <button type="button" className="btn btn-sm btn-outline-success" disabled={working !== null} onClick={() => decide(c, s, 'keep')}>
                        {working === id ? 'Working…' : 'Keep'}
                      </button>
                      {s.canRefuse && (
                        <button type="button" className="btn btn-sm btn-outline-danger" disabled={working !== null} onClick={() => setConfirming(id)}>Refuse</button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}
