import { useCallback, useEffect, useState } from 'react';
import { getNovaAdmin, setNovaEnabled } from '@services/api/novaAdmin';

/**
 * Superadmin → Nova — 021Fixes / 07.
 *
 * Today's share of the free AI pool (set by the console each night), what is
 * used and left, and when it resets; the last 30 days; the 50 most frequent
 * questions Nova couldn't answer (masked: numbers and codes removed), which
 * is what the notes should cover next; and Nova's switch for this school.
 */
const fmt = (n) => Math.round(Number(n) || 0).toLocaleString('en-US');
const nairobi = (value, opts) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Nairobi', ...opts }).format(new Date(value));
const timeOf = (iso) => nairobi(iso, { hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\s?(am|pm)$/i, (m) => ` ${m.trim().toLowerCase()}`);
const dayOf = (value) => nairobi(value, { day: 'numeric', month: 'short' });
const REASONS = { no_match: 'Not in the notes', model_unknown: 'Notes didn’t cover it', none_of_these: '“None of these”', mismatch: 'Didn’t match the screen', forbidden_topic: 'Off-limits topic', ai_error: 'Couldn’t reach the AI' };

export default function NovaCard() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => getNovaAdmin().then(setData).catch((err) => setError(err?.message || 'Could not load Nova.')), []);
  useEffect(() => { load(); }, [load]);

  const toggle = async () => {
    const next = !data.enabled;
    if (!next && !window.confirm('Turn Nova off for this school? Teachers will no longer see the Nova button.')) return;
    setBusy(true);
    try {
      const r = await setNovaEnabled(next);
      setData((d) => ({ ...d, enabled: r.enabled }));
    } catch (err) {
      setError(err?.message || 'That did not work.');
    } finally {
      setBusy(false);
    }
  };

  if (error) return <div className="alert alert-danger small" role="alert">{error}</div>;
  if (!data) return null;
  const t = data.today;

  return (
    <div className="card mt-4" data-testid="nova-card">
      <div className="card-header d-flex align-items-center justify-content-between gap-2 flex-wrap">
        <h2 className="h5 mb-0"><i className="bi bi-stars me-2" aria-hidden="true" />Nova</h2>
        <div className="form-check form-switch mb-0">
          <input id="nova-switch" className="form-check-input" type="checkbox" role="switch" checked={data.enabled} disabled={busy} onChange={toggle} />
          <label className="form-check-label small" htmlFor="nova-switch">Nova for this school</label>
        </div>
      </div>
      <div className="card-body">
        {!data.enabled && <p className="small text-muted">Nova is off for this school: teachers don&apos;t see the Nova button.</p>}
        {t.aiDownSince && (
          <div className="alert alert-warning small" role="status">
            Nova can&apos;t reach its AI since {dayOf(t.aiDownSince)}, {timeOf(new Date(t.aiDownSince).toISOString())}. Teachers get answers from the notes meanwhile.
          </div>
        )}
        <div className="row g-3 mb-3 small">
          <div className="col-6 col-md-3"><div className="text-muted">Today&apos;s share</div><strong>{fmt(t.share)}</strong> <span className="text-muted">neurons</span></div>
          <div className="col-6 col-md-3"><div className="text-muted">Used</div><strong>{fmt(t.used)}</strong></div>
          <div className="col-6 col-md-3"><div className="text-muted">Left</div><strong>{fmt(t.left)}</strong></div>
          <div className="col-6 col-md-3"><div className="text-muted">Resets</div><span>resets at {timeOf(t.resetsAt)}</span></div>
        </div>
        <h3 className="h6">The last 30 days</h3>
        {data.days.length === 0 ? <p className="small text-muted">No questions yet.</p> : (
          <div className="table-responsive mb-3">
            <table className="table table-sm small mb-0">
              <thead><tr><th>Day</th><th className="text-end">Questions</th><th className="text-end">AI / written</th><th className="text-end">👍 / 👎</th><th className="text-end">Rested</th></tr></thead>
              <tbody>
                {data.days.map((d) => (
                  <tr key={d.date}>
                    <td>{dayOf(`${d.date}T12:00:00Z`)}</td>
                    <td className="text-end">{fmt(d.questions)}</td>
                    <td className="text-end">{`${fmt(d.aiAnswers)} / ${fmt(d.writtenAnswers)}`}</td>
                    <td className="text-end">{`${fmt(d.up)} / ${fmt(d.down)}`}</td>
                    <td className="text-end">{fmt(d.cooldowns)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <h3 className="h6">Questions Nova couldn&apos;t answer</h3>
        {data.gaps.length === 0 ? <p className="small text-muted">None yet.</p> : (
          <div className="table-responsive">
            <table className="table table-sm small mb-0">
              <thead><tr><th>Question (masked)</th><th className="text-end">Times</th><th>Tab</th><th>Why</th></tr></thead>
              <tbody>
                {data.gaps.map((g) => (
                  <tr key={`${g.sample}|${g.tab}|${g.reason}`}>
                    <td>{g.sample}</td>
                    <td className="text-end">{fmt(g.count)}</td>
                    <td>{g.tab ?? '—'}</td>
                    <td>{REASONS[g.reason] ?? g.reason ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
