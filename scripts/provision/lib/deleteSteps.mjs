/**
 * Delete a school — 016Fixes / 14 (owner answer 9: everything pertaining to
 * it). The console has already suspended it and marked it Deleting. Here:
 *   0. access: the owner's login can SEE the project (200). A 403/404 is a
 *      failure, never "already gone": Google answers 403 both for a project
 *      that is gone and for a login without access, and treating that as done
 *      would make the console forget a school that still exists;
 *   1. its Worker and the Worker's secrets (Cloudflare: immediate);
 *   2. its budget alert (while the project can still be the quota project);
 *   3. its billing link (frees the billing account's project slot now, not
 *      after Google's 30 days);
 *   4. its Google project: Firestore, every login, Storage, the service
 *      account (Google erases it after 30 days; the id is never reusable).
 * Then the console forgets it (its entry, sealed secret, relay records).
 * Each step sees its work already done, so a failed delete can be re-run.
 *
 * ctx: { job, google: { g, poll }, cf, billingAccount }
 */
const CRM = 'https://cloudresourcemanager.googleapis.com/v3';
const BILLING = 'https://cloudbilling.googleapis.com/v1';
const BUDGETS = 'https://billingbudgets.googleapis.com/v1';
export const PILOT_PROJECT = 'online-tutoring-6d71a';

export function checkDeletable(job) {
  const pilot = job.workerName === 'online-tutoring' || job.projectId === PILOT_PROJECT || job.pilot === true;
  if (pilot && job.pilotConfirmed !== true) throw new Error('refusing to delete the pilot without the owner\'s extra confirmation');
  if (!pilot && !/^ot-[a-z0-9-]+$/.test(job.projectId ?? '')) throw new Error(`refusing to delete project ${job.projectId}`);
  if (!job.workerName || job.workerName === 'online-tutoring-console') throw new Error(`refusing to delete Worker ${job.workerName}`);
  return true;
}

const project = (ctx) => ctx.google.g('GET', `${CRM}/projects/${ctx.job.projectId}`);
const pending = (p) => p?.state === 'DELETE_REQUESTED';

export function deleteSteps() {
  return [
    {
      name: 'access',
      describe: 'check the owner\'s login can see the Google project',
      async run(ctx) {
        try {
          ctx.project = await project(ctx);
        } catch (err) {
          if (err?.status === 403 || err?.status === 404) throw new Error(`Google will not show project ${ctx.job.projectId} (${err.status}): it is gone already, or the login has no access. Nothing was deleted; check the project in the Google console.`);
          throw err;
        }
        return { state: ctx.project?.state ?? '' };
      },
    },
    {
      name: 'worker',
      describe: 'delete the Worker and its secrets',
      async done(ctx) { return ctx.cf.secretNames(ctx.job.workerName) === null; },
      async run(ctx) {
        ctx.cf.remove(ctx.job.workerName);
        if (ctx.cf.secretNames(ctx.job.workerName) !== null) throw new Error('the Worker is still there after the delete');
      },
    },
    {
      name: 'budget',
      describe: 'remove its budget alert',
      async done(ctx) {
        if (!ctx.billingAccount || pending(ctx.project)) return true;
        const list = await ctx.google.g('GET', `${BUDGETS}/${ctx.billingAccount}/budgets`, undefined, { quota: ctx.job.projectId });
        ctx.budgets = (list?.budgets ?? []).filter((b) => b.displayName === `school ${ctx.job.projectId}`);
        return ctx.budgets.length === 0;
      },
      async run(ctx) {
        for (const b of ctx.budgets ?? []) await ctx.google.g('DELETE', `${BUDGETS}/${b.name}`, undefined, { quota: ctx.job.projectId });
      },
    },
    {
      name: 'billing',
      describe: 'unlink it from the billing account',
      async done(ctx) {
        if (pending(ctx.project)) return true;
        const info = await ctx.google.g('GET', `${BILLING}/projects/${ctx.job.projectId}/billingInfo`, undefined, { quota: ctx.job.projectId });
        return info?.billingEnabled !== true;
      },
      async run(ctx) {
        await ctx.google.g('PUT', `${BILLING}/projects/${ctx.job.projectId}/billingInfo`, { billingAccountName: '' }, { quota: ctx.job.projectId });
      },
    },
    {
      name: 'project',
      describe: 'delete the Google project (Google erases it after 30 days)',
      async done(ctx) { return pending(await project(ctx)); },
      async run(ctx) {
        const op = await ctx.google.g('DELETE', `${CRM}/projects/${ctx.job.projectId}`);
        if (op?.name && !op.done) await ctx.google.poll(CRM, op);
        if (!pending(await project(ctx))) throw new Error('Google did not mark the project for deletion');
      },
    },
  ];
}
