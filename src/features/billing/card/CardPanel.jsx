import { useEffect, useRef, useState } from 'react';
import { refreshCard, cardPage } from '@services/api/billing';
import { useToast } from '@/context/ToastContext';
import { cardName, cardExpiry, cardWarning } from './cardExpiry';

/**
 * 019Fixes — the card the plan renews from, and Change card: Paystack's own
 * page, in a new tab (it has no way back to us). Paystack doesn't tell us when
 * a card is changed, so we ask: when this opens, and when the teacher returns.
 */
export default function CardPanel({ subscription }) {
  const { showError } = useToast();
  const [asked, setAsked] = useState(null); // Paystack's answer, newer than the subscription's copy
  const [busy, setBusy] = useState(false);
  const away = useRef(false);

  useEffect(() => {
    let stopped = false;
    const ask = () => refreshCard().then((r) => { if (!stopped && r.card) setAsked(r.card); }, () => { /* the card we know stays */ });
    const onReturn = () => { if (away.current && document.visibilityState === 'visible') ask(); };
    ask();
    document.addEventListener('visibilitychange', onReturn);
    return () => { stopped = true; document.removeEventListener('visibilitychange', onReturn); };
  }, []);

  const card = asked ?? subscription.card;
  const warning = cardWarning(card, Date.now());
  const missed = subscription.renews === false && subscription.countdownFrom != null;

  const change = async () => {
    // Opened at the press itself, or browsers block it as a pop-up.
    const tab = window.open('', '_blank');
    if (tab) tab.opener = null;
    setBusy(true);
    try {
      const { url } = await cardPage();
      away.current = true;
      if (tab) tab.location.replace(url);
      else window.location.href = url;
    } catch (err) {
      tab?.close();
      showError(err?.message ?? 'Could not open the page for changing your card. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={`card mb-4 ${warning ? 'border-warning border-2' : ''}`} aria-labelledby="card-heading" data-testid="your-card">
      <div className="card-body">
        <div className="d-flex flex-wrap align-items-center justify-content-between gap-3">
          <div>
            <h2 id="card-heading" className="h6 fw-bold mb-1">Your card</h2>
            {card ? (
              <span>
                <i className="bi bi-credit-card me-2" aria-hidden="true" />
                {cardName(card)}
                {cardExpiry(card) && <span className="text-muted"> · {warning === 'expired' ? 'expired' : 'expires'} {cardExpiry(card)}</span>}
              </span>
            ) : <span className="text-muted">Your plan renews from your card.</span>}
          </div>
          <button type="button" className={`btn ${warning ? 'btn-warning' : 'btn-outline-primary'}`} onClick={change} disabled={busy}>
            {busy && <span className="spinner-border spinner-border-sm me-2" aria-hidden="true" />}
            Change card
          </button>
        </div>
        {warning && (
          <p className="fw-semibold mt-3 mb-0" role="status">
            <i className="bi bi-exclamation-triangle-fill text-warning me-2" aria-hidden="true" />
            {warning === 'expired' ? 'This card has expired.' : 'This card expires at the end of this month.'} Change it so your plan keeps renewing.
          </p>
        )}
        {missed && (
          <p className="mt-3 mb-0">
            Your last payment did not go through. Changing the card does not pay for it: to pay now, press Renew below. You can use a new card there.
          </p>
        )}
        <p className="small text-muted mt-3 mb-0">
          Change card opens Paystack&apos;s secure page in a new tab: press <strong>Replace Card</strong> there. Paystack takes a very
          small amount to check the new card and refunds it straight away.
        </p>
      </div>
    </section>
  );
}
