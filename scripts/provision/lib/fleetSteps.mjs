/**
 * Fleet releases — 016Fixes / 13 (owner answer 8: every release goes to all
 * schools, pilot first). The pilot is released as today (Workers Builds →
 * promote); this sends the SAME commit to every other ready or suspended
 * school, one at a time: its rules and indexes, then its Worker (its secrets
 * stay), then a health check that it serves its own project. The first
 * failure rolls THAT school back to the version it had, and stops.
 *
 * ctx: { cf, firebaseDeploy(projectId), writeConfig(workerName) → path, fetchImpl, sleep }
 */

export async function schoolAnswers(ctx, target, tries = 12) {
  const f = ctx.fetchImpl ?? ((...a) => fetch(...a));
  const sleep = ctx.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  for (let i = 0; i < tries; i += 1) {
    try {
      if ((await f(`${target.url}/api/health`)).status === 200) {
        const boot = await (await f(`${target.url}/api/public/bootstrap`)).json();
        if (boot?.firebase?.projectId === target.projectId) return true;
      }
    } catch { /* not yet */ }
    await sleep(5000);
  }
  return false;
}

export function releaseSteps(targets) {
  return targets.map((t) => ({
    name: `school:${t.slug}`.slice(0, 60),
    describe: `rules, then the Worker ${t.workerName}, then its health`,
    async run(ctx) {
      if (t.pilot) throw new Error('the pilot is released by its own flow, not the fleet');
      const before = ctx.cf.deployments(t.workerName)[0]?.versions?.[0] ?? null;
      try {
        await ctx.firebaseDeploy(t.projectId);
        const versionId = ctx.cf.deploy(ctx.writeConfig(t.workerName));
        if (!(await schoolAnswers(ctx, t))) throw new Error('the school did not answer after the update');
        return { versionId, previous: before ?? '' };
      } catch (err) {
        if (before) {
          try { ctx.cf.rollback(t.workerName, before, 'fleet release failed: back to the previous version'); } catch { /* reported below */ }
          throw new Error(`${err.message}; rolled back to its previous version`);
        }
        throw err;
      }
    },
  }));
}

/** Back to the version before the current one (the console's per-school "Roll back"). */
export function rollbackSteps(targets) {
  return targets.map((t) => ({
    name: `rollback:${t.slug}`.slice(0, 60),
    describe: `${t.workerName} back to its previous version`,
    async run(ctx) {
      if (t.pilot) throw new Error('roll the pilot back with its own flow');
      const deployments = ctx.cf.deployments(t.workerName);
      const current = deployments[0]?.versions?.[0];
      const previous = deployments.map((d) => d.versions?.[0]).find((v) => v && v !== current);
      if (!previous) throw new Error('there is no earlier version to go back to');
      ctx.cf.rollback(t.workerName, previous, 'rolled back from the owner console');
      if (!(await schoolAnswers(ctx, t))) throw new Error('the school did not answer after the rollback');
      return { versionId: previous };
    },
  }));
}
