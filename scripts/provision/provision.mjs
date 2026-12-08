// 016Fixes / 11 — create a school (run by .github/workflows/provision-school.yml).
//   JOB_ID=<console job id> node provision.mjs     (DRY_RUN=true: list the steps, touch nothing)
// Runs in the checkout of the commit the pilot serves, with ./dist built.
// Settings: CONSOLE_URL, PROVISION_SECRET, GOOGLE_REFRESH_TOKEN, CLOUDFLARE_API_TOKEN,
// CLOUDFLARE_ACCOUNT_ID, BILLING_ACCOUNT, SCHOOL_SHARED_ENV, FIRESTORE_LOCATION (nam5).
import { readFileSync, writeFileSync } from 'node:fs';
import { consoleApi } from './lib/consoleApi.mjs';
import { provisionSteps } from './lib/provisionSteps.mjs';
import { runSteps, StepFailed, safeDetail } from './lib/steps.mjs';
import { schoolWranglerConfig } from './lib/schoolConfig.mjs';
import { google, cf, firebaseDeploy, writeSecretsFile, removeFile, sharedEnv, makeSaKey, mask, log } from './lib/runtime.mjs';

const jobId = process.env.JOB_ID ?? '';
const dryRun = process.env.DRY_RUN === 'true';
const steps = provisionSteps();

if (dryRun) {
  log(`dry run for job ${jobId || '(none)'}: ${steps.length} steps, nothing touched`);
  await runSteps(steps, {}, async () => {}, { dryRun: true, log });
  process.exit(0);
}

const api = consoleApi({ url: process.env.CONSOLE_URL, secret: process.env.PROVISION_SECRET });
const report = (step, status, extra) => api.report(jobId, step, status, extra);
try {
  const { job } = await api.job(jobId);
  if (job?.kind !== 'provision') throw new Error('not a provisioning job');
  mask(job.consoleSecret);
  // The console makes ot-<slug ≤22>-<4>: at most 30 characters, Google's limit.
  if (!/^ot-[a-z0-9-]{4,27}$/.test(job.projectId) || !job.workerName || !/^https:\/\//.test(job.url)) throw new Error('the job is incomplete');
  const configPath = 'wrangler.school.json';
  writeFileSync(configPath, JSON.stringify(schoolWranglerConfig(readFileSync('wrangler.jsonc', 'utf8'), { workerName: job.workerName }), null, 1));
  const gc = await google();
  const ctx = {
    job, google: gc, cf: cf(), sharedEnv: sharedEnv(), billingAccount: process.env.BILLING_ACCOUNT,
    location: process.env.FIRESTORE_LOCATION || 'nam5', configPath, writeSecretsFile, removeFile,
    firebaseDeploy: (id) => firebaseDeploy(id), saKey: () => makeSaKey(gc.g, job.projectId),
  };
  log(`provisioning ${job.workerName} (${steps.length} steps)`);
  await runSteps(steps, ctx, report, { log });
  await report('done', 'ok', { detail: 'the school is up; the console finishes its setup' });
  log('done');
} catch (err) {
  if (!(err instanceof StepFailed)) await report('start', 'failed', { detail: safeDetail(err) }).catch(() => {});
  console.error(`provisioning stopped: ${safeDetail(err)}`);
  process.exit(1);
}
