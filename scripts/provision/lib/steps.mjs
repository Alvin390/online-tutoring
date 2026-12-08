/**
 * The step runner — 016Fixes / 11, 13, 14. Each step: { name, done?, run }.
 * `done(ctx)` true → reported "skipped" (a re-run resumes where it stopped).
 * A failure is reported with plain words and stops the run (StepFailed).
 */
export class StepFailed extends Error {
  constructor(step, cause) { super(`Failed at ${step}: ${cause?.message ?? cause}`); this.step = step; this.cause = cause; }
}

/** Plain words for a report: no tokens, keys or long blobs. */
export function safeDetail(err) {
  return String(err?.message ?? err ?? '')
    .replaceAll(String.fromCharCode(27), '').replace(/\[[0-9;]{1,8}m/g, '') // terminal colours
    .replace(/(ya29\.|1\/\/|sk_(live|test)_|eyJ)[A-Za-z0-9._\-/+=]+/g, '***')
    .replace(/-----BEGIN[\s\S]*?-----END[^-]*-----/g, '***')
    // Long hex (console secrets, keys) and long base64 (encryption keys).
    .replace(/\b[0-9a-fA-F]{32,}\b/g, '***')
    .replace(/[A-Za-z0-9+/]{40,}={0,2}/g, '***')
    .slice(0, 400);
}

export async function runSteps(steps, ctx, report, { dryRun = false, log = () => {} } = {}) {
  const results = [];
  for (const [index, step] of steps.entries()) {
    const label = `${index + 1}/${steps.length} ${step.name}`;
    if (dryRun) {
      log(`[dry run] ${label}: ${step.describe ?? step.name}`);
      results.push({ step: step.name, status: 'dry_run' });
      continue;
    }
    const t0 = Date.now();
    await report(step.name, 'running');
    try {
      if (step.done && await step.done(ctx)) {
        await report(step.name, 'skipped', { detail: 'already done' });
        results.push({ step: step.name, status: 'skipped' });
        log(`${label}: already done`);
        continue;
      }
      const data = await step.run(ctx);
      const secs = Math.round((Date.now() - t0) / 1000);
      await report(step.name, 'ok', { detail: `${secs} s`, ...(data && typeof data === 'object' ? { data } : {}) });
      results.push({ step: step.name, status: 'ok', secs });
      log(`${label}: ok (${secs} s)`);
    } catch (err) {
      const detail = safeDetail(err);
      await report(step.name, 'failed', { detail }).catch(() => {});
      log(`${label}: FAILED: ${detail}`);
      throw new StepFailed(step.name, err);
    }
  }
  return results;
}
