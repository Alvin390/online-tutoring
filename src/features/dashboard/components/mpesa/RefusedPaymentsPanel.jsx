import { useCallback, useEffect, useState } from 'react';
import { listRefusedPayments, acceptRefusedPayment, dismissRefusedPayment } from '@services/api/mpesa';
import SharedBefore from './SharedBefore';

/**
 * Refused payments — 015Fixes / 05 (owner, 2026-12-03). A student whose
 * M-Pesa message was already used is refused; the teacher sees them here and
 * can Accept (it goes through as sent: a registration to Approvals, a fee
 * receipt to Receipt to review) or Dismiss. Read when opened and on Refresh
 * only; nothing listens. Lazy; shown with payments.oneUsePerMpesa on.
 */

const WHAT = {
  register: 'registered with',
  resubmit: 'resubmitted with',
  fee: 'sent a fee receipt with',
};
/** What Accept did, in words (approvals off: a registration goes straight in). */
export function acceptedLine(r, approvals) {
  const who = r.name || 'The student';
  if (r.action === 'fee') return `Accepted. ${who}’s receipt is now waiting in Receipt to review.`;
  return approvals ? `Accepted. ${who} is now waiting in Approvals.` : `Accepted. ${who} is registered.`;
}

export function refusalLine(r) {
  const who = r.name || 'A student';
  const where = [r.class, r.sessionName].filter(Boolean).join(', ');
  const held = r.heldBySelf ? 'already used by the same number' : `already used by ${r.heldBy || 'another student'}`;
  // 015Fixes / 06: Pay now is never refused (the money has moved) — shown so
  // the teacher can check the other use; Dismiss only.
  if (r.action === 'stk') {
    return `${who}${where ? ` (${where})` : ''} paid with Pay now; its M-Pesa code was ${held}. The payment is recorded.`;
  }
  return `${who}${where ? ` (${where})` : ''} ${WHAT[r.action] ?? 'used'} an M-Pesa message ${held}.`;
}

export default function RefusedPaymentsPanel({ approvals = true }) {
  const [open, setOpen] = useState(false);
  // 015Fixes / 07: a second tab, Shared before (read when chosen).
  const [view, setView] = useState('refused');
  const [rows, setRows] = useState(null);
  const [busy, setBusy] = useState(false);
  const [working, setWorking] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      const res = await listRefusedPayments();
      setRows(res.refusals ?? []);
    } catch (err) {
      setError(err?.message || 'Could not load the refused payments.');
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => { if (open && view === 'refused') load(); }, [open, view, load]);

  const act = async (row, kind) => {
    setWorking(row.id);
    setError('');
    setNotice('');
    try {
      if (kind === 'accept') {
        await acceptRefusedPayment(row.id);
        setNotice(acceptedLine(row, approvals));
      } else {
        await dismissRefusedPayment(row.id);
      }
      setRows((list) => (list ?? []).filter((r) => r.id !== row.id));
    } catch (err) {
      setError(err?.message || 'That did not work. Please try again.');
    } finally {
      setWorking(null);
    }
  };

  return (
    <div className="card mb-3" data-testid="refused-payments">
      <div className="card-body py-2 d-flex align-items-center justify-content-between gap-2 flex-wrap">
        <div>
          <strong>
            <i className="bi bi-receipt-cutoff me-2" aria-hidden="true" />
            Refused payments{rows ? ` (${rows.length})` : ''}
          </strong>
          <div className="small text-muted">M-Pesa messages refused because they were already used. Accept one that really is theirs (for example, siblings).</div>
        </div>
        <div className="d-flex gap-2">
          {open && view === 'refused' && (
            <button type="button" className="btn btn-sm btn-outline-secondary" onClick={load} disabled={busy}>
              <i className="bi bi-arrow-clockwise me-1" aria-hidden="true" />
              Refresh
            </button>
          )}
          <button type="button" className="btn btn-sm btn-outline-primary" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
            {open ? 'Hide' : 'Show refused'}
          </button>
        </div>
      </div>
      {open && (
        <div className="card-body pt-0">
          <ul className="nav nav-tabs small mb-2" role="tablist">
            {[['refused', 'Refused'], ['shared', 'Shared before']].map(([id, label]) => (
              <li key={id} className="nav-item" role="presentation">
                <button
                  type="button" role="tab" aria-selected={view === id}
                  className={`nav-link py-1 ${view === id ? 'active' : ''}`}
                  onClick={() => setView(id)}
                >
                  {label}
                </button>
              </li>
            ))}
          </ul>
          {view === 'shared' ? <SharedBefore /> : (<>
          {busy && !rows && <div className="text-muted small">Loading…</div>}
          {error && <div className="alert alert-danger small py-2 mb-2" role="alert">{error}</div>}
          {notice && <div className="alert alert-success small py-2 mb-2" role="status">{notice}</div>}
          {rows && rows.length === 0 && <div className="text-muted small">No refused payments.</div>}
          {rows && rows.length > 0 && (
            <ul className="list-group list-group-flush">
              {rows.map((r) => (
                <li key={r.id} className="list-group-item px-0" data-testid="refused-row">
                  <div className="small">{refusalLine(r)}</div>
                  <div className="small text-muted">
                    M-Pesa code: <code>{r.code}</code>
                    {r.tries > 1 ? ` · tried ${r.tries} times` : ''}
                  </div>
                  {r.message && (
                    <details className="small">
                      <summary>Message</summary>
                      <p className="bg-light p-2 rounded mt-1 mb-0">{r.message}</p>
                    </details>
                  )}
                  <div className="d-flex gap-2 mt-1">
                    {r.canAccept && (
                      <button type="button" className="btn btn-sm btn-success" disabled={working !== null} onClick={() => act(r, 'accept')}>
                        {working === r.id ? 'Working…' : 'Accept'}
                      </button>
                    )}
                    <button type="button" className="btn btn-sm btn-outline-secondary" disabled={working !== null} onClick={() => act(r, 'dismiss')}>
                      Dismiss
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          </>)}
        </div>
      )}
    </div>
  );
}
