// 016Fixes / 14 — delete a school (run by .github/workflows/delete-school.yml).
//   JOB_ID=<console job id> node delete.mjs     (DRY_RUN=true: list the steps)
import { consoleApi } from './lib/consoleApi.mjs';
import { deleteSteps, checkDeletable } from './lib/deleteSteps.mjs';
import { runSteps, StepFailed, safeDetail } from './lib/steps.mjs';
import { google, cf, log } from './lib/runtime.mjs';

const jobId = process.env.JOB_ID ?? '';
const steps = deleteSteps();
if (process.env.DRY_RUN === 'true') {
  log(`dry run for job ${jobId || '(none)'}: nothing touched`);
  await runSteps(steps, {}, async () => {}, { dryRun: true, log });
  process.exit(0);
}
const api = consoleApi({ url: process.env.CONSOLE_URL, secret: process.env.PROVISION_SECRET });
const report = (step, status, extra) => api.report(jobId, step, status, extra);
try {
  const { job } = await api.job(jobId);
  if (job?.kind !== 'delete') throw new Error('not a delete job');
  checkDeletable(job);
  const ctx = { job, google: await google(), cf: cf(), billingAccount: process.env.BILLING_ACCOUNT };
  log(`deleting ${job.workerName}`);
  await runSteps(steps, ctx, report, { log });
  await report('done', 'ok', { detail: 'deleted; Google erases the project after 30 days' });
} catch (err) {
  if (!(err instanceof StepFailed)) await report('start', 'failed', { detail: safeDetail(err) }).catch(() => {});
  console.error(`delete stopped: ${safeDetail(err)}`);
  process.exit(1);
}
