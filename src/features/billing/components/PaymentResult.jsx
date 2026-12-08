import { useEffect, useState } from 'react';
import { getSchoolPayments } from '@services/api/billing';
import { TIERS } from '@shared/constants/tiers';
import { longDay } from '../renewal';

/**
 * Back from Paystack — 017Fixes. Says plainly what the payment bought: paid
 * early, the new month starts when the current one ends (no days lost); paid
 * late, it has started. Shown only once the payment is RECORDED (Paystack's
 * webhook), never on the strength of the address alone.
 */
const EVERY_MS = 3000;
const TRIES = 20;

export default function PaymentResult({ reference, onPaid }) {
  const [payment, setPayment] = useState(null);
  const [gaveUp, setGaveUp] = useState(false);

  useEffect(() => {
    let timer; let stopped = false; let tries = 0;
    const look = async () => {
      tries += 1;
      try {
        const { items } = await getSchoolPayments();
        if (stopped) return;
        const found = items.find((p) => p.id === `paystack_${reference}`);
        if (found) {
          setPayment(found);
          onPaid?.();
          return;
        }
      } catch { /* try again */ }
      if (stopped) return;
      if (tries >= TRIES) setGaveUp(true);
      else timer = setTimeout(look, EVERY_MS);
    };
    look();
    return () => { stopped = true; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reference]);

  if (payment) {
    const plan = TIERS[payment.tier]?.name ?? 'your plan';
    const early = payment.periodFrom != null && payment.periodFrom > Date.now();
    return (
      <div className="alert alert-success d-flex gap-3 align-items-start" role="status" data-testid="payment-received">
        <i className="bi bi-check-circle-fill fs-4" aria-hidden="true" />
        <div>
          <h2 className="h6 fw-bold mb-1">Payment received. Thank you!</h2>
          {early ? (
            <p className="mb-0">
              Your current plan carries on until <strong>{longDay(payment.periodFrom)}</strong>. Your new {plan} month
              starts then and runs to <strong>{longDay(payment.periodTo)}</strong>, so you lose no days by paying early.
            </p>
          ) : (
            <p className="mb-0">
              {plan} is active now{payment.periodTo != null && <>, until <strong>{longDay(payment.periodTo)}</strong></>}.
            </p>
          )}
        </div>
      </div>
    );
  }

  if (gaveUp) {
    return (
      <div className="alert alert-warning" role="status" data-testid="payment-waiting">
        We have not had confirmation of a payment yet. If you paid, your plan updates here by itself, usually within a
        few minutes; please don&apos;t pay again. If you did not finish paying, choose a plan below.
      </div>
    );
  }

  return (
    <div className="alert alert-info d-flex gap-2 align-items-center" role="status" data-testid="payment-checking">
      <span className="spinner-border spinner-border-sm" aria-hidden="true" />
      Confirming your payment…
    </div>
  );
}
