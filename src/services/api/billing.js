import { apiGet, apiPost } from './client';

/**
 * Billing calls — Phase 03.
 *
 * `initializeCheckout` takes a tier NAME and a channel, never an amount. The
 * server looks the price up from the tier; the endpoint's Zod schema is strict,
 * so a body carrying `amount` is rejected rather than ignored.
 */

export const getBillingStatus = () => apiGet('/api/billing/status');

export const initializeCheckout = (tier, channel) =>
  apiPost('/api/billing/initialize', { tier, channel });

export const cancelSubscription = () => apiPost('/api/billing/manage', { action: 'cancel' });

export const resumeSubscription = () => apiPost('/api/billing/manage', { action: 'resume' });

export const scheduleDowngrade = (tier) =>
  apiPost('/api/billing/manage', { action: 'schedule_downgrade', tier });

/** Superadmin only — grants a tier with no payment. */
export const grantTier = (tier) => apiPost('/api/billing/manage', { action: 'grant', tier });

/** Undo a scheduled downgrade before it takes effect — Phase 13 / 05 D3. */
export const cancelDowngrade = () => apiPost('/api/billing/manage', { action: 'cancel_downgrade' });

/** 013Fixes / 21: the school's payments, newest first, 20 a page ({ items, nextCursor }). */
export const getSchoolPayments = (cursor) => apiPost('/api/billing/payments', cursor ? { cursor } : {});

/** 019Fixes: which card Paystack charges now ({ card, canChangeCard }), and Paystack's page for changing it ({ url }). */
export const refreshCard = () => apiPost('/api/billing/card', { action: 'refresh' });
export const cardPage = () => apiPost('/api/billing/card', { action: 'change' });
