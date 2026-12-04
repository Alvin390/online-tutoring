/**
 * Delete a school — 016Fixes / 14 (owner answer 9: everything pertaining to
 * it). The console has already suspended it and marked it Deleting. Here:
 *   1. its Worker and the Worker's secrets (Cloudflare: immediate);
 *   2. its budget alert;
 *   3. its Google project: Firestore, every login, Storage, the service
 *      account (Google erases it after 30 days; the id is never reusable).
 * Then the console forgets it (its entry, sealed secret, relay records).
 * Each step sees its work already done, so a failed delete can be re-run.
 *
 * ctx: { job, google: { g, poll }, cf, billingAccount }
 */
const CRM = 'https://cloudresourcemanager.googleapis.com/v3';
const PILOT_PROJECT = 'online-tutoring-6d71a';

export function checkDeletable(job) {
  const pilot = job.workerName === 'online-tutoring' || job.projectId === PILOT_PROJECT || job.pilot === true;
  if (pilot && job.pilotConfirmed !== true) throw new Error('refusing to delete the pilot without the owner\'s extra confirmation');
  if (!pilot && !/^ot-[a-z0-9-]+$/.test(job.projectId ?? '')) throw new Error(`refusing to delete project ${job.projectId}`);
  if (!job.workerName || /^online-tutoring-console$/.test(job.workerName)) throw new Error(`refusing to delete Worker ${job.workerName}`);
  return true;
}

export function deleteSteps() {
  return [
    {
      name: 'worker',
      describe: 'delete the Worker and its secrets',
      async done(ctx) { return ctx.cf.secretNames(ctx.job.workerName) === null; },
      async run(ctx) { ctx.cf.remove(ctx.job.workerName); },
    },
    {
      name: 'budget',
      describe: 'remove its budget alert',
      async done(ctx) {
        if (!ctx.billingAccount) return true;
        const list = await ctx.google.g('GET', `https://billingbudgets.googleapis.com/v1/${ctx.billingAccount}/budgets`, undefined, { ok: [200, 403, 404] });
        ctx.budgets = (list?.budgets ?? []).filter((b) => b.displayName === `school ${ctx.job.projectId}`);
        return ctx.budgets.length === 0;
      },
      async run(ctx) {
        for (const b of ctx.budgets ?? []) await ctx.google.g('DELETE', `https://billingbudgets.googleapis.com/v1/${b.name}`);
      },
    },
    {
      name: 'project',
      describe: 'delete the Google project (Google erases it after 30 days)',
      async done(ctx) {
        const p = await ctx.google.g('GET', `${CRM}/projects/${ctx.job.projectId}`, undefined, { ok: [200, 403, 404] });
        return !p?.state || p.state === 'DELETE_REQUESTED';
      },
      async run(ctx) {
        const op = await ctx.google.g('DELETE', `${CRM}/projects/${ctx.job.projectId}`);
        await ctx.google.poll(CRM, op);
      },
    },
  ];
}
