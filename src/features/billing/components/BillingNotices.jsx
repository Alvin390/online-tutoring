import { lazy, Suspense } from 'react';
import { useBilling } from '../context/BillingContext';
import { renewalState } from '../renewal';
import { cardWarning } from '../card/cardExpiry';
import GracePeriodCountdown from './GracePeriodCountdown';

// 019Fixes: loaded only for a card in its last month.
const CardExpiryNotice = lazy(() => import('../card/CardExpiryNotice'));

/** The red renewal alert; otherwise, if the school's card is running out, that. */
export default function BillingNotices() {
  const billing = useBilling();
  const card = billing.billingEnabled ? billing.subscription?.card : null;
  const warning = card ? cardWarning(card, Date.now()) : null;
  return (
    <>
      <GracePeriodCountdown />
      {warning && !renewalState(billing, Date.now()).open && (
        <Suspense fallback={null}><CardExpiryNotice card={card} warning={warning} /></Suspense>
      )}
    </>
  );
}
