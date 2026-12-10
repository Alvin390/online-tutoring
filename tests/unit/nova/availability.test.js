// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { featureAvailability, requiredPlanFor } from '../../../api/_lib/nova/availability.js';
import { DEFAULT_PLANS } from '../../../api/_lib/plans.js';

const note = (over = {}) => ({ id: 'n', planFeature: null, flags: [], setup: [], billing: false, ...over });
const ctx = (plan, over = {}) => ({ plan: DEFAULT_PLANS[plan], flags: {}, setup: {}, isLocked: false, ...over });

describe('featureAvailability', () => {
  it('Bronze asking about fees is a plan question, and the cheapest plan with it is Silver', () => {
    const fees = note({ planFeature: 'fees', flags: ['fees.enabled'] });
    expect(featureAvailability(fees, ctx('bronze', { flags: { 'fees.enabled': true } }))).toBe('locked_plan');
    expect(requiredPlanFor(fees)).toBe('silver');
  });
  it('a switch that is off is never presented as an upgrade problem', () => {
    const fees = note({ planFeature: 'fees', flags: ['fees.enabled'] });
    expect(featureAvailability(fees, ctx('gold', { flags: { 'fees.enabled': false } }))).toBe('switched_off');
    expect(featureAvailability(fees, ctx('bronze', { flags: { 'fees.enabled': false } }))).toBe('switched_off');
  });
  it('a feature on the plan that is not set up yet needs setup', () => {
    const stk = note({ planFeature: 'mpesaStk', setup: ['mpesaLive'] });
    expect(featureAvailability(stk, ctx('gold', { setup: { mpesaLive: false } }))).toBe('needs_setup');
    expect(featureAvailability(stk, ctx('gold', { setup: { mpesaLive: true } }))).toBe('available');
  });
  it('a locked school can only use billing notes', () => {
    expect(featureAvailability(note(), ctx('gold', { isLocked: true }))).toBe('locked_school');
    expect(featureAvailability(note({ billing: true }), ctx('gold', { isLocked: true }))).toBe('available');
  });
  it('a note with no plan feature is available on every plan', () => {
    expect(featureAvailability(note(), ctx('bronze'))).toBe('available');
    expect(requiredPlanFor(note())).toBe(null);
  });
  it('reads the school\'s own plan, so a superadmin override of the plan counts', () => {
    const fees = note({ planFeature: 'fees' });
    const bronzeWithFees = { ...DEFAULT_PLANS.bronze, features: { ...DEFAULT_PLANS.bronze.features, fees: true } };
    expect(featureAvailability(fees, { plan: bronzeWithFees, flags: {}, setup: {}, isLocked: false })).toBe('available');
  });
});
