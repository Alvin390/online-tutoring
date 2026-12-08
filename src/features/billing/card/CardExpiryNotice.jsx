import { useState } from 'react';
import { Link } from 'react-router-dom';
import { cardName, cardMonth } from './cardExpiry';

const DISMISS_KEY = 'card-expiry-dismissed';

/** 019Fixes — on the dashboard: the card is about to run out, or has. Dismissed until the next visit. */
export default function CardExpiryNotice({ card, warning }) {
  const [dismissed, setDismissed] = useState(() => sessionStorage.getItem(DISMISS_KEY) === 'true');
  if (dismissed) return null;
  const dismiss = () => {
    sessionStorage.setItem(DISMISS_KEY, 'true');
    setDismissed(true);
  };
  return (
    <div className="alert alert-warning rounded-0 mb-0 px-3 py-2 d-flex align-items-center justify-content-center gap-3 flex-wrap" role="status" data-testid="card-expiry">
      <span>
        <i className="bi bi-credit-card me-2" aria-hidden="true" />
        Your {cardName(card)} {warning === 'expired' ? 'has expired' : `expires at the end of ${cardMonth(card)}`}. Change it so your plan keeps renewing.
      </span>
      <Link to="/billing" className="btn btn-warning btn-sm fw-semibold">Change card</Link>
      <button type="button" className="btn-close" onClick={dismiss} aria-label="Dismiss card reminder" />
    </div>
  );
}
