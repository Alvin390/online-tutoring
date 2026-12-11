/**
 * Nova's written answers — 021Fixes / 04. Used whenever the AI isn't:
 * a cool-down, an empty pool, a failed or unsafe model reply, a locked
 * school, and every reply where the feature isn't available (the code
 * decides those; the model never phrases a plan or a lock). English only:
 * the notes are written in English.
 *
 * For anything not available, the reason REPLACES the steps: a Bronze
 * teacher is never shown fee steps they can't use.
 */
const PLAN_NAMES = { bronze: 'Bronze', silver: 'Silver', gold: 'Gold' };
export const planName = (id) => PLAN_NAMES[id] ?? 'a higher plan';

/** What each setup check asks the teacher to do (api/_lib/nova/setupChecks.js). */
export const SETUP_TEXT = Object.freeze({
  smsReady: 'SMS needs setting up first: open the Messages tab and finish Set up SMS (your school name and a test message to your phone).',
  mpesaLive: 'Pay now needs M-Pesa connected for your school, which our team sets up. Ask through Help & feedback.',
});

const kes = (n) => `KES ${Number(n).toLocaleString('en-US')}`;

/** One plain line about the plan a note's feature comes with. */
export function planLine(entry) {
  const price = Number.isFinite(entry.priceKes) ? ` (${kes(entry.priceKes)} a month)` : '';
  return `${entry.note.title} comes with ${planName(entry.requiredPlan)}${price}. You can change your plan on the Billing tab.`;
}

/**
 * @param entry { note, availability, requiredPlan, priceKes, setupMissing: string[] }
 * @returns a NovaReply (without quota)
 */
export function writtenAnswer(entry) {
  const { note, availability } = entry;
  const base = { steps: [], notes: [noteRef(entry)], written: true };
  switch (availability) {
    case 'locked_school':
      return { ...base, type: 'locked', starters: 'billing', text: `Your account is locked right now, so ${lower(note.title)} isn't available until you renew. I can walk you through renewing: ask me "How do I renew?"` };
    case 'locked_plan':
      return { ...base, type: 'locked', text: `${note.summary} ${planLine(entry)}` };
    case 'switched_off':
      return { ...base, type: 'switched_off', text: `${note.title} is switched off for your school right now. If you need it, ask through Help & feedback.` };
    case 'needs_setup': {
      const todo = (entry.setupMissing ?? []).map((id) => SETUP_TEXT[id]).filter(Boolean);
      return { ...base, type: 'needs_setup', text: `${note.summary} Before you can use it: ${todo.join(' ') || 'it needs setting up first.'}` };
    }
    default:
      return { ...base, type: note.steps.length ? 'steps' : 'answer', text: note.summary, steps: [...note.steps] };
  }
}

export function noteRef({ note, availability, requiredPlan = null, priceKes = null }) {
  return { id: note.id, title: note.title, availability, requiredPlan: requiredPlan ?? null, priceKes: Number.isFinite(priceKes) ? priceKes : null };
}

const lower = (s) => s.charAt(0).toLowerCase() + s.slice(1);
