import { useEffect, useState, lazy, Suspense } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { m } from 'framer-motion';
import { useBilling } from '@features/billing/context/BillingContext';
import { useToast } from '@/context/ToastContext';
import { TIERS, TIER_ORDER, TIER_RANK, formatKes } from '@shared/constants/tiers';
import { limitLines } from '@shared/constants/plans';
import {
  initializeCheckout,
  cancelSubscription,
  resumeSubscription,
  scheduleDowngrade,
  cancelDowngrade,
} from '@services/api/billing';
import logger from '@utils/logger';
import HelpFeedbackButton from '@features/reports/components/HelpFeedbackButton';
import UsageBars from '@features/billing/usage/UsageBars';
import { planEnd } from '@/features/billing/planEnd';
import { renewalState, nextMonthStart, paidAhead, longDay } from '@/features/billing/renewal';

/** 013Fixes / 26: "3 December 2026", Nairobi's day. */
const formatNairobiDay = (ms) => new Date(ms).toLocaleDateString('en-KE', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Nairobi' });

// 013Fixes / 21: loaded only when "Show payments" is pressed.
const SchoolPayments = lazy(() => import('@/features/billing/payments/SchoolPayments'));
// 019Fixes: loaded only for a school that pays by card.
const CardPanel = lazy(() => import('@/features/billing/card/CardPanel'));
// 017Fixes: loaded only on the way back from Paystack.
const PaymentResult = lazy(() => import('@/features/billing/components/PaymentResult'));

/** The payment we are coming back from (our own reference, in Paystack's return address). */
function returningReference(search) {
  const ref = new URLSearchParams(search).get('ref');
  return ref && /^sub_[a-z]+_[0-9a-f]{32}$/.test(ref) ? ref : null;
}


/**
 * Billing page — Phase 03 D3/D6/D8.
 *
 * The one non-obvious requirement this page carries: **the M-Pesa renewal
 * limitation is disclosed at the moment of choice**, not in terms of service.
 *
 * Paystack can only auto-charge card and bank authorizations
 * (paystack_docs.txt:1345); mobile-money authorizations are not reusable. So an
 * M-Pesa subscriber must renew by hand every month. Someone who discovers that
 * only when they get locked out has been misled, so the callout sits inline on
 * the M-Pesa option and is restated after payment.
 */

const CHANNELS = [
  {
    id: 'card',
    label: 'Card',
    icon: 'bi-credit-card',
    autoRenews: true,
    blurb: 'Renews automatically each month. Cancel any time.',
  },
  {
    id: 'mobile_money',
    label: 'M-Pesa',
    icon: 'bi-phone',
    autoRenews: false,
    blurb: 'Cannot renew automatically — you will renew by hand each month.',
  },
  // NO BANK OPTION. It was offered and always failed with "No active channel
  // to process transaction. Please contact merchant", because direct bank
  // debit is not available on a Kenyan Paystack account:
  //
  //   "Card payment channels are available on all Paystack accounts, while the
  //    other payment channels are only available in countries where they're
  //    supported."  — upgrade/paystack_docs.txt:4949
  //
  // Card and M-Pesa are the two that work for KES. Add bank back only for a
  // market where the account actually has it enabled.
];

const STATUS_COPY = {
  trialing: { label: 'Free trial', tone: 'info', icon: 'bi-hourglass-split' },
  active: { label: 'Active', tone: 'success', icon: 'bi-check-circle-fill' },
  past_due: { label: 'Payment due', tone: 'warning', icon: 'bi-exclamation-triangle-fill' },
  grace: { label: 'Grace period', tone: 'warning', icon: 'bi-clock-fill' },
  locked: { label: 'Locked', tone: 'danger', icon: 'bi-lock-fill' },
  cancelled: { label: 'Cancelling', tone: 'secondary', icon: 'bi-x-circle' },
  expired: { label: 'Expired', tone: 'danger', icon: 'bi-slash-circle' },
};

function formatDate(value) {
  if (!value) return null;
  const ms =
    typeof value === 'number'
      ? value
      : typeof value?.toMillis === 'function'
        ? value.toMillis()
        : typeof value?.seconds === 'number'
          ? value.seconds * 1000
          : Date.parse(value);
  if (Number.isNaN(ms)) return null;
  return new Date(ms).toLocaleDateString('en-KE', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

export default function BillingPage() {
  const {
    subscription, status, tier, isLocked, loading, refresh, plan: schoolPlan,
    billingEnabled, inGrace, graceEndsAt, endsAt, countdownFrom,
  } = useBilling();
  const { search, pathname } = useLocation();
  const navigate = useNavigate();
  const [paidRef] = useState(() => returningReference(search));
  const handlePaid = () => {
    navigate(pathname, { replace: true }); // a reload or bookmark doesn't announce it again
    refresh();
  };
  // 013Fixes / 27: each plan's price is the server's (the shared Paystack
  // plans, on the status call); none until it has answered.
  const priceOf = (id) => schoolPlan?.prices?.[id] ?? null;
  const ends = planEnd(subscription);
  // 013Fixes / 07: each card's words and limits as the superadmin set them.
  const catalog = schoolPlan?.catalog ?? null;
  const { showError, showSuccess } = useToast();

  const [selectedTier, setSelectedTier] = useState(null);
  const [channel, setChannel] = useState('card');
  const [busy, setBusy] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [showPayments, setShowPayments] = useState(false);
  const [confirmDowngrade, setConfirmDowngrade] = useState(null);

  const currentRank = TIER_RANK[tier] ?? 0;

  /**
   * Has the subscription actually ended?
   *
   * Only these two statuses cut access (subscription.js ACCESS_GRANTED lists
   * the rest as still granted), and they are the only ones where re-buying the
   * SAME plan is the natural action.
   */
  const hasLapsed = status === 'expired' || status === 'locked';

  // 017Fixes: and while the red alert is on (it says "Renew now"): every plan
  // can be paid for, and the month paid for starts when this one ends.
  const [now, setNow] = useState(() => Date.now());
  const { open: alertOn, deadline } = renewalState({ billingEnabled, inGrace, graceEndsAt, endsAt, countdownFrom }, now);
  useEffect(() => {
    // Wake when the alert starts or ends (a timer can wait ~24 days at most).
    const wait = Math.min(...[countdownFrom, deadline].filter((t) => t != null && t > Date.now()).map((t) => t - Date.now()));
    if (!Number.isFinite(wait) || wait > 2_000_000_000) return undefined;
    const id = setTimeout(() => setNow(Date.now()), wait + 50);
    return () => clearTimeout(id);
  }, [countdownFrom, deadline, now]);
  const canPay = hasLapsed || alertOn;
  const startsOn = alertOn ? nextMonthStart(subscription, now) : null;
  const ahead = paidAhead(subscription, now);
  // Why the current plan's own button is off, when it is.
  const renewNote = subscription?.comp ? 'This plan was given to you. There is nothing to pay.'
    : subscription?.renews ? 'Renews by itself from your card.'
      : ahead ? 'Your next month is already paid for.'
        : countdownFrom != null && countdownFrom > now ? `You can renew from ${longDay(countdownFrom)}.` : null;
  const statusCopy = STATUS_COPY[status] ?? null;
  const chosenChannel = CHANNELS.find((c) => c.id === channel);

  const handleCheckout = async (tierId) => {
    setBusy(true);
    try {
      const result = await initializeCheckout(tierId, channel);

      if (!result.autoRenews) {
        // Restated after the choice, before the redirect — the second half of
        // "told at the moment of choice".
        showSuccess(
          'Taking you to M-Pesa. Remember: this plan does not renew automatically — we will remind you before it lapses.'
        );
      }

      window.location.href = result.authorizationUrl;
    } catch (err) {
      logger.error('Checkout failed', err);
      showError(err?.message ?? 'Could not start checkout. Please try again.');
      setBusy(false);
    }
  };

  /**
   * A downgrade is NOT a purchase, and must not run checkout.
   *
   * This button used to call handleCheckout(tier), which charged the teacher
   * the full lower-tier price immediately, restarted the billing period —
   * discarding the remainder of the period they had already paid for — and, on
   * card, left the previous subscription running at Paystack. The note beneath
   * it has always promised "takes effect at the end of your current period",
   * which is what api/billing/manage.js schedule_downgrade actually does. That
   * endpoint existed and simply had no caller.
   */
  const handleDowngrade = async (tierId) => {
    setBusy(true);
    try {
      const result = await scheduleDowngrade(tierId);
      showSuccess(
        `Scheduled. You keep ${TIERS[tier]?.name ?? 'your current plan'} until ${
          formatDate(result.effectiveAt) ?? 'the end of your period'
        }, then move to ${TIERS[tierId]?.name}.`
      );
      setConfirmDowngrade(null);
      await refresh();
    } catch (err) {
      logger.error('Downgrade scheduling failed', err);
      showError(err?.message ?? 'Could not schedule that change.');
    } finally {
      setBusy(false);
    }
  };

  /** Phase 13 / 05 D3: keep the current plan instead of the scheduled downgrade. */
  const handleKeepPlan = async () => {
    setBusy(true);
    try {
      const result = await cancelDowngrade();
      if (result.manualRenewalNeeded) {
        showError(result.note ?? 'Your plan stays as it is, but please renew manually at the end of this period.');
      } else {
        showSuccess(`You stay on ${TIERS[tier]?.name ?? 'your current plan'}. The scheduled change is cancelled.`);
      }
      await refresh();
    } catch (err) {
      logger.error('Cancel downgrade failed', err);
      showError(err?.message ?? 'Could not cancel the scheduled change.');
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async () => {
    setBusy(true);
    try {
      const result = await cancelSubscription();
      showSuccess(
        `Cancelled. You keep full access until ${formatDate(result.accessUntil) ?? 'the end of your period'}.`
      );
      setConfirmCancel(false);
      await refresh();
    } catch (err) {
      showError(err?.message ?? 'Could not cancel. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const handleResume = async () => {
    setBusy(true);
    try {
      const result = await resumeSubscription();
      if (result?.manualRenewalNeeded) showError(result.note);
      else showSuccess('Your subscription will continue as normal.');
      await refresh();
    } catch (err) {
      showError(err?.message ?? 'Could not resume. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="container py-5" style={{ maxWidth: 1100 }}>
      <div className="d-flex justify-content-between align-items-center mb-4 flex-wrap gap-2">
        <div>
          <h1 className="fw-bold h3 mb-1">Your plan</h1>
          <p className="text-muted mb-0">Manage your subscription and billing.</p>
        </div>
        <div className="d-flex gap-2 flex-wrap">
          {/* Shown even when locked: a teacher stuck at renewal is exactly
              who needs a way to reach us. */}
          <HelpFeedbackButton className="btn btn-outline-primary" />
          {!isLocked && (
            <Link to="/dashboard" className="btn btn-outline-secondary">
              <i className="bi bi-arrow-left me-2" aria-hidden="true" />
              Back to dashboard
            </Link>
          )}
        </div>
      </div>

      {/* Lockout notice. Never says "you didn't pay" to anyone but the teacher,
          and students see an entirely different message elsewhere. */}
      {isLocked && (
        <div className="alert alert-danger d-flex gap-3 align-items-start" role="alert">
          <i className="bi bi-lock-fill fs-4" aria-hidden="true" />
          <div>
            <h2 className="h6 fw-bold mb-1">Your account is locked</h2>
            <p className="mb-0">
              Your students currently see &ldquo;classes are temporarily unavailable&rdquo;.
              Renewing below restores everything immediately — none of your data has
              been touched.
            </p>
          </div>
        </div>
      )}

      {paidRef && (
        <Suspense fallback={null}><PaymentResult reference={paidRef} onPaid={handlePaid} /></Suspense>
      )}

      {/* Current status */}
      {!loading && statusCopy && (
        <m.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          className="card mb-4"
        >
          <div className="card-body d-flex flex-wrap gap-4 align-items-center justify-content-between">
            <div>
              <span className="text-muted small d-block">Current plan</span>
              <span className="fs-4 fw-bold">
                {tier ? TIERS[tier]?.name : 'No plan'}{' '}
                <span className={`badge text-bg-${statusCopy.tone} align-middle`}>
                  {/* Icon + text, never colour alone. */}
                  <i className={`bi ${statusCopy.icon} me-1`} aria-hidden="true" />
                  {statusCopy.label}
                </span>
              </span>
            </div>

            {/* 013Fixes / 18: always say when the plan ends (Nairobi time). */}
            {ends && (
              <div data-testid="plan-ends">
                <span className="text-muted small d-block">{ends.label}</span>
                <span className="fw-semibold">{ends.text}</span>
              </div>
            )}

            {/* 017Fixes: a month paid for early. */}
            {ahead && (
              <div data-testid="paid-ahead">
                <span className="text-muted small d-block">Next month (paid)</span>
                <span className="fw-semibold">
                  {TIERS[ahead.tier]?.name ?? 'Your plan'}, {longDay(ahead.from)} to {longDay(ahead.to)}
                </span>
              </div>
            )}

            {subscription?.renewalMode && (
              <div>
                <span className="text-muted small d-block">Renewal</span>
                <span className="fw-semibold">
                  {subscription.renewalMode === 'auto' ? 'Automatic' : 'Manual (M-Pesa)'}
                </span>
              </div>
            )}

            <div className="ms-auto">
              {subscription?.cancelAtPeriodEnd ? (
                <button className="btn btn-primary" onClick={handleResume} disabled={busy}>
                  Keep my subscription
                </button>
              ) : (
                tier && (
                  <button
                    className="btn btn-outline-danger"
                    onClick={() => setConfirmCancel(true)}
                    disabled={busy}
                  >
                    Cancel subscription
                  </button>
                )
              )}
            </div>
          </div>

          {/* 013Fixes / 26: the package's price changed (the Paystack plans are
              shared); it applies from the school's next payment. */}
          {schoolPlan?.priceChange && (
            <div className="card-footer bg-light small" data-testid="price-change">
              <i className="bi bi-tag me-2" aria-hidden="true" />
              New price: <strong>{formatKes(schoolPlan.priceChange.to)}</strong> a month
              {schoolPlan.priceChange.fromDate ? ` from your next payment on ${formatNairobiDay(schoolPlan.priceChange.fromDate)}` : ' from your next payment'}.
            </div>
          )}

          {subscription?.scheduledTierChange?.tier && (
            <div className="card-footer bg-light small d-flex flex-wrap align-items-center gap-2" data-testid="scheduled-change">
              <span className="flex-grow-1">
                <i className="bi bi-info-circle me-2" aria-hidden="true" />
                Downgrade to <strong>{TIERS[subscription.scheduledTierChange.tier]?.name}</strong> scheduled for{' '}
                {formatDate(subscription.scheduledTierChange.effectiveAt ?? subscription.currentPeriodEnd)}
                {priceOf(subscription.scheduledTierChange.tier) != null && ` (${formatKes(priceOf(subscription.scheduledTierChange.tier))}/month from then)`}.
                Your data from this plan is kept and comes back if you upgrade again.
              </span>
              <button type="button" className="btn btn-outline-primary btn-sm" onClick={handleKeepPlan} disabled={busy}>
                Keep {TIERS[tier]?.name ?? 'my plan'} instead
              </button>
            </div>
          )}
        </m.div>
      )}

      {subscription?.canChangeCard && (
        <Suspense fallback={null}><CardPanel subscription={subscription} /></Suspense>
      )}

      {/* 013Fixes / 21: the school's payments, one paged query when opened. */}
      <section className="card mb-4" aria-labelledby="payments-heading">
        <div className="card-body">
          <div className="d-flex align-items-center justify-content-between gap-2">
            <h2 id="payments-heading" className="h6 fw-bold mb-0">Payments</h2>
            {!showPayments && (
              <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => setShowPayments(true)}>
                Show payments
              </button>
            )}
          </div>
          {showPayments && (
            <div className="mt-3">
              <Suspense fallback={<span className="spinner-border spinner-border-sm text-muted" role="status" aria-label="Loading" />}>
                <SchoolPayments />
              </Suspense>
            </div>
          )}
        </div>
      </section>

      {/* Cancel confirmation — states the exact date, per Q8. */}
      {confirmCancel && (
        <div className="alert alert-warning" role="alert">
          <h2 className="h6 fw-bold">Cancel your subscription?</h2>
          <p>
            You keep full access until{' '}
            <strong>{formatDate(subscription?.currentPeriodEnd) ?? 'the end of your period'}</strong>.
            Nothing is deleted, and you can undo this at any point before then.
          </p>
          <div className="d-flex gap-2">
            <button className="btn btn-danger btn-sm" onClick={handleCancel} disabled={busy}>
              Yes, cancel
            </button>
            <button
              className="btn btn-outline-secondary btn-sm"
              onClick={() => setConfirmCancel(false)}
              disabled={busy}
            >
              Keep it
            </button>
          </div>
        </div>
      )}

      {/* Downgrade confirmation. Names the date and the new price, because the
          two questions a teacher has are "when does this bite" and "what will I
          pay". Nothing is charged now. */}
      {confirmDowngrade && (
        <div className="alert alert-warning" role="alert">
          <h2 className="h6 fw-bold">
            Move to {TIERS[confirmDowngrade]?.name} at the end of this period?
          </h2>
          <p className="mb-2">
            You keep <strong>{TIERS[tier]?.name ?? 'your current plan'}</strong> and everything
            in it until{' '}
            <strong>{formatDate(subscription?.currentPeriodEnd) ?? 'the end of your period'}</strong>.
            From then you pay{' '}
            <strong>{priceOf(confirmDowngrade) != null ? formatKes(priceOf(confirmDowngrade)) : 'its price'}</strong>/month instead of{' '}
            {priceOf(tier) != null ? formatKes(priceOf(tier)) : 'your current price'}.
          </p>
          <p className="small text-muted mb-3">
            <strong>You are not charged now.</strong> Your fees, calendar and campaign history
            from the higher plan are kept and hidden, and come back if you upgrade again.
            You can undo this before the date by choosing your current plan again.
          </p>
          <div className="d-flex gap-2">
            <button
              className="btn btn-warning btn-sm"
              onClick={() => handleDowngrade(confirmDowngrade)}
              disabled={busy}
            >
              {busy ? <span className="spinner-border spinner-border-sm me-2" /> : null}
              Schedule the change
            </button>
            <button
              className="btn btn-outline-secondary btn-sm"
              onClick={() => setConfirmDowngrade(null)}
              disabled={busy}
            >
              Keep {TIERS[tier]?.name ?? 'my plan'}
            </button>
          </div>
        </div>
      )}

      {/* Payment method — chosen BEFORE the plan, because it changes what the
          plan buttons mean. */}
      {startsOn != null && (
        <div className="alert alert-info d-flex gap-3 align-items-start mt-4 mb-0" role="status" data-testid="renew-early">
          <i className="bi bi-calendar-check fs-5" aria-hidden="true" />
          <div>
            <strong>Pay now and lose no days.</strong> Your current plan carries on until {longDay(startsOn)}; the month
            you pay for starts then, whether you renew, switch or upgrade.
          </div>
        </div>
      )}

      <h2 className="h5 fw-bold mt-5 mb-1">How would you like to pay?</h2>
      <p className="text-muted small mb-3">
        Choose one, then press a plan below. Paystack&apos;s secure page opens there for your card or M-Pesa details.
      </p>
      <div className="row g-3 mb-2">
        {CHANNELS.map((c) => (
          <div className="col-md-4" key={c.id}>
            <button
              type="button"
              // p-0: a <button> styled as a card. The old global
              // `* { padding: 0 }` reset used to strip the browser's button
              // padding; without it "M-Pesa" wrapped (Phase 13 / 07 D5).
              className={`card h-100 w-100 text-start border-2 p-0 ${
                channel === c.id ? 'border-primary' : 'border-light'
              }`}
              onClick={() => setChannel(c.id)}
              aria-pressed={channel === c.id}
            >
              <div className="card-body">
                <div className="d-flex align-items-center gap-2 mb-2">
                  <i className={`bi ${c.icon} fs-4`} aria-hidden="true" />
                  <span className="fw-bold">{c.label}</span>
                  {!c.autoRenews && (
                    <span className="badge text-bg-warning ms-auto">Manual renewal</span>
                  )}
                </div>
                <p className="small text-muted mb-0">{c.blurb}</p>
              </div>
            </button>
          </div>
        ))}
      </div>

      {/* The disclosure. Inline, at the moment of choice — not in terms. */}
      {chosenChannel && !chosenChannel.autoRenews && (
        <div className="alert alert-warning d-flex gap-3 align-items-start" role="alert">
          <i className="bi bi-info-circle-fill fs-5" aria-hidden="true" />
          <div>
            <strong>M-Pesa cannot renew automatically.</strong> Our payment provider can
            only set up automatic monthly charges on cards and bank accounts. We will
            remind you by email before your plan ends, and you renew by hand each month.
            Choose <strong>Card</strong> if you would
            rather not think about it.
          </div>
        </div>
      )}

      {/* 013Fixes / 12: usage against the plan (counted daily; never a lockout). */}
      {schoolPlan?.usage && (
        <div className="mt-4">
          <UsageBars usage={schoolPlan.usage} title="Your plan's usage" smsUnits={schoolPlan.smsUnits ?? null} />
        </div>
      )}

      {/* Plans */}
      <h2 className="h5 fw-bold mt-5 mb-3">Choose a plan</h2>
      <div className="row g-4">
        {TIER_ORDER.map((id) => {
          const entry = catalog?.[id];
          const plan = entry
            ? { ...TIERS[id], tagline: entry.card.tagline, features: [...entry.card.bullets, ...limitLines(entry.limits)] }
            : TIERS[id];
          const isCurrent = tier === id;
          const isDowngrade = TIER_RANK[id] < currentRank;
          // The renew button appears ONLY on the plan they were already on,
          // once it has lapsed or while the red alert is on (017Fixes). Every
          // other card keeps its upgrade/switch action.
          const isRenewal = isCurrent && canPay;

          return (
            <div className="col-md-4" key={id}>
              <div className={`card h-100 ${isCurrent ? 'border-primary border-2' : ''}`}>
                <div className="card-body d-flex flex-column">
                  <div className="d-flex justify-content-between align-items-start">
                    <h3 className="h5 fw-bold mb-0">{plan.name}</h3>
                    {isCurrent && <span className="badge text-bg-primary">Current</span>}
                  </div>
                  <p className="text-muted small">{plan.tagline}</p>

                  <div className="my-3">
                    <span className="fs-3 fw-bold" data-testid={`price-${id}`}>{priceOf(id) != null ? formatKes(priceOf(id)) : '—'}</span>
                    <span className="text-muted">/month</span>
                  </div>

                  <ul className="list-unstyled small flex-grow-1">
                    {plan.features.map((f) => (
                      <li key={f} className="mb-1">
                        <i className="bi bi-check2 text-success me-2" aria-hidden="true" />
                        {f}
                      </li>
                    ))}
                  </ul>

                  <button
                    className={`btn w-100 ${
                      isRenewal ? 'btn-success' : isCurrent ? 'btn-outline-secondary' : 'btn-primary'
                    }`}
                    // A lapsed plan is buyable again, so "your current plan"
                    // must stop disabling the button once the subscription has
                    // ended — otherwise the one plan the teacher most wants to
                    // pay for is the only one they cannot click.
                    disabled={busy || (isCurrent && !canPay)}
                    onClick={() => {
                      setSelectedTier(id);
                      // A downgrade schedules; everything else buys. While the
                      // red alert is on a switch buys too: the next month, on
                      // the plan chosen.
                      if (isDowngrade && !canPay) setConfirmDowngrade(id);
                      else handleCheckout(id);
                    }}
                  >
                    {busy && selectedTier === id ? (
                      <>
                        <span className="spinner-border spinner-border-sm me-2" />
                        Starting checkout…
                      </>
                    ) : isRenewal ? (
                      <>
                        <i className="bi bi-arrow-clockwise me-1" aria-hidden="true" />
                        {`Renew ${plan.name}`}
                      </>
                    ) : isCurrent ? (
                      'Your current plan'
                    ) : isDowngrade ? (
                      `Switch to ${plan.name}`
                    ) : (
                      `Upgrade to ${plan.name}`
                    )}
                  </button>

                  {/* Only while a period is actually running. Once the
                      subscription has lapsed there is no period left to ride
                      out, so this becomes an ordinary purchase and the promise
                      would be false. */}
                  {startsOn != null && (
                    <p className="small text-muted mt-2 mb-0">Starts on {longDay(startsOn)}.</p>
                  )}
                  {isCurrent && !canPay && renewNote && (
                    <p className="small text-muted mt-2 mb-0" data-testid="renew-note">{renewNote}</p>
                  )}
                  {isDowngrade && !canPay && (
                    <p className="small text-muted mt-2 mb-0">
                      Takes effect at the end of your current period. Nothing is deleted.
                    </p>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

    </div>
  );
}
