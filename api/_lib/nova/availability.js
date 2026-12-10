/**
 * Can this school use the feature a note is about, right now? — 021Fixes / 01.
 *
 * The code decides, never the model. The order matters: a locked school is
 * told about billing only; a switch that is off is never presented as an
 * upgrade problem; a feature the plan lacks is a plan question (with the
 * cheapest plan that has it); one the plan has but the school has not set up
 * says what is missing.
 *
 * `plan` is the SCHOOL's resolved plan (schoolPlan), even when the person
 * asking is the superadmin: requireFeature waves a superadmin through every
 * feature, but Nova must show the owner what this school's teachers see.
 */
import { lowestPlanWith, mergePlans } from '../plans.js';

/** @returns {'available'|'locked_plan'|'switched_off'|'needs_setup'|'locked_school'} */
export function featureAvailability(note, { plan, flags = {}, setup = {}, isLocked = false }) {
  if (isLocked && note.billing !== true) return 'locked_school';
  if (note.flags.some((f) => flags[f] !== true)) return 'switched_off';
  if (note.planFeature && plan?.features?.[note.planFeature] !== true) return 'locked_plan';
  if (note.setup.some((s) => setup[s] === false)) return 'needs_setup';
  return 'available';
}

/** The cheapest plan that includes the note's feature, or null (every plan). */
export function requiredPlanFor(note, overrides = null) {
  if (!note.planFeature) return null;
  return lowestPlanWith(note.planFeature, overrides ? mergePlans(overrides) : undefined);
}
