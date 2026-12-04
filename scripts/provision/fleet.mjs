// 016Fixes / 13 — release the pilot's build to every other school, or roll one
// back (run by .github/workflows/fleet-deploy.yml, in the checkout of the
// pilot's commit with ./dist built). JOB_ID=<console job id> node fleet.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { consoleApi } from './lib/consoleApi.mjs';
import { releaseSteps, rollbackSteps } from './lib/fleetSteps.mjs';
import { runSteps, StepFailed, safeDetail } from './lib/steps.mjs';
import { schoolWranglerConfig } from './lib/schoolConfig.mjs';
import { cf, firebaseDeploy, log } from './lib/runtime.mjs';

const jobId = process.env.JOB_ID ?? '';
if (process.env.DRY_RUN === 'true') {
  const sample = [{ slug: 'example', workerName: 'example', projectId: 'ot-example-abcd', url: 'https://example.invalid' }];
  log('dry run: for each ready or suspended school besides the pilot, one at a time:');
  await runSteps(releaseSteps(sample), {}, async () => {}, { dryRun: true, log });
  process.exit(0);
}
const api = consoleApi({ url: process.env.CONSOLE_URL, secret: process.env.PROVISION_SECRET });
const report = (step, status, extra) => api.report(jobId, step, status, extra);
try {
  const { job } = await api.job(jobId);
  if (job?.kind !== 'fleet') throw new Error('not a fleet job');
  const targets = (job.targets ?? []).filter((t) => !t.pilot);
  const base = readFileSync('wrangler.jsonc', 'utf8');
  const ctx = {
    cf: cf(),
    firebaseDeploy: (id) => firebaseDeploy(id),
    writeConfig: (workerName) => { const p = 'wrangler.school.json'; writeFileSync(p, JSON.stringify(schoolWranglerConfig(base, { workerName }), null, 1)); return p; },
  };
  const steps = job.mode === 'rollback' ? rollbackSteps(targets) : releaseSteps(targets);
  log(`${job.mode}: ${targets.length} school(s), one at a time`);
  await runSteps(steps, ctx, report, { log });
  await report('done', 'ok', { detail: `${targets.length} school(s)` });
} catch (err) {
  if (!(err instanceof StepFailed)) await report('start', 'failed', { detail: safeDetail(err) }).catch(() => {});
  console.error(`fleet stopped: ${safeDetail(err)}`);
  process.exit(1);
}
