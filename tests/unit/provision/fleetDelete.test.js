// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { releaseSteps, rollbackSteps } from '../../../scripts/provision/lib/fleetSteps.mjs';
import { deleteSteps, checkDeletable } from '../../../scripts/provision/lib/deleteSteps.mjs';
import { runSteps, StepFailed } from '../../../scripts/provision/lib/steps.mjs';

/**
 * 016Fixes / 13, 14 — fleet releases stop at the first failure and roll that
 * school back; a delete never "succeeds" on a project it cannot see.
 */

const school = (slug, extra = {}) => ({ id: slug, slug, workerName: slug, projectId: `ot-${slug}-ab12`, url: `https://${slug}.example`, ...extra });
const noReport = async () => {};

function fakeFetch(projectFor) {
  return async (url) => {
    const u = new URL(url);
    if (u.pathname === '/api/health') return new Response('{}', { status: 200 });
    return new Response(JSON.stringify({ firebase: { projectId: projectFor(u.host) } }), { status: 200 });
  };
}

function fakeCf({ failDeployFor = null } = {}) {
  const versions = {};
  return {
    log: [],
    deployments(name) { return [{ versions: [versions[name] ?? `${name}-v1`] }, { versions: [`${name}-v0`] }]; },
    deploy(config) { const name = this.lastName; if (name === failDeployFor) throw new Error('upload failed'); versions[name] = `${name}-v2`; this.log.push(`deploy ${name}`); return `${name}-v2`; },
    rollback(name, v) { this.log.push(`rollback ${name} ${v}`); versions[name] = v; },
  };
}

describe('fleet release', () => {
  it('one school at a time: rules, Worker, health', async () => {
    const cf = fakeCf();
    const rules = [];
    const ctx = {
      cf, sleep: async () => {},
      firebaseDeploy: async (id) => rules.push(id),
      writeConfig: (name) => { cf.lastName = name; return 'wrangler.school.json'; },
      fetchImpl: fakeFetch((host) => `ot-${host.split('.')[0]}-ab12`),
    };
    await runSteps(releaseSteps([school('one'), school('two')]), ctx, noReport);
    expect(rules).toEqual(['ot-one-ab12', 'ot-two-ab12']);
    expect(cf.log).toEqual(['deploy one', 'deploy two']);
  });

  it('a school that does not answer is rolled back, and the release stops there', async () => {
    const cf = fakeCf();
    const ctx = {
      cf, sleep: async () => {},
      firebaseDeploy: async () => {},
      writeConfig: (name) => { cf.lastName = name; return 'x'; },
      fetchImpl: fakeFetch((host) => (host.startsWith('one') ? 'someone-else' : `ot-${host.split('.')[0]}-ab12`)),
    };
    const err = await runSteps(releaseSteps([school('one'), school('two')]), ctx, noReport).catch((e) => e);
    expect(err).toBeInstanceOf(StepFailed);
    expect(err.message).toMatch(/rolled back/);
    expect(cf.log).toEqual(['deploy one', 'rollback one one-v1']);
  });

  it('never touches the pilot', async () => {
    const err = await runSteps(releaseSteps([school('online-tutoring', { pilot: true })]), { cf: fakeCf() }, noReport).catch((e) => e);
    expect(err.message).toMatch(/pilot/);
  });

  it('rollback: back to the version before the current one', async () => {
    const cf = fakeCf();
    const ctx = { cf, sleep: async () => {}, fetchImpl: fakeFetch((host) => `ot-${host.split('.')[0]}-ab12`) };
    await runSteps(rollbackSteps([school('one')]), ctx, noReport);
    expect(cf.log).toEqual(['rollback one one-v0']);
  });
});

function fakeGoogle({ projectStatus = 200, state = 'ACTIVE', billingEnabled = true, budgets = [] } = {}) {
  const calls = [];
  let current = state;
  const g = vi.fn(async (method, url, body) => {
    calls.push(`${method} ${url.replace(/^https:\/\/([^/]+).*?(\/projects\/|\/budgets).*$/, '$1')}`);
    if (url.includes('cloudresourcemanager') && method === 'GET') {
      if (projectStatus !== 200) { const e = new Error(`GET → ${projectStatus}`); e.status = projectStatus; throw e; }
      return { state: current };
    }
    if (url.includes('cloudresourcemanager') && method === 'DELETE') { current = 'DELETE_REQUESTED'; return { done: true }; }
    if (url.endsWith('/billingInfo') && method === 'GET') return { billingEnabled };
    if (url.endsWith('/billingInfo') && method === 'PUT') { billingEnabled = body.billingAccountName !== ''; return {}; }
    if (url.endsWith('/budgets') && method === 'GET') return { budgets };
    return {};
  });
  return { g, poll: async () => ({}), calls };
}

describe('delete', () => {
  const job = { id: 'j', kind: 'delete', workerName: 'test-school', projectId: 'ot-test-school-ab12' };
  const cfDel = () => { let exists = true; return { secretNames: () => (exists ? ['X'] : null), remove: vi.fn(() => { exists = false; return true; }) }; };

  it('removes the Worker, the budget, the billing link, then the project', async () => {
    const google = fakeGoogle({ budgets: [{ name: 'billingAccounts/B/budgets/1', displayName: 'school ot-test-school-ab12' }, { name: 'billingAccounts/B/budgets/2', displayName: 'school other' }] });
    const cf = cfDel();
    await runSteps(deleteSteps(), { job, google, cf, billingAccount: 'billingAccounts/B' }, noReport);
    expect(cf.remove).toHaveBeenCalledWith('test-school');
    const deletes = google.g.mock.calls.filter(([m]) => m === 'DELETE').map(([, u]) => u);
    expect(deletes).toEqual(['https://billingbudgets.googleapis.com/v1/billingAccounts/B/budgets/1', 'https://cloudresourcemanager.googleapis.com/v3/projects/ot-test-school-ab12']);
    expect(google.g.mock.calls.some(([m, u, b]) => m === 'PUT' && u.endsWith('/billingInfo') && b.billingAccountName === '')).toBe(true);
  });

  it('a project Google will not show (403/404) is a FAILURE, and nothing is deleted', async () => {
    for (const status of [403, 404]) {
      const cf = cfDel();
      const err = await runSteps(deleteSteps(), { job, google: fakeGoogle({ projectStatus: status }), cf, billingAccount: 'billingAccounts/B' }, noReport).catch((e) => e);
      expect(err).toBeInstanceOf(StepFailed);
      expect(err.step).toBe('access');
      expect(cf.remove).not.toHaveBeenCalled();
    }
  });

  it('a re-run after the project was marked for deletion completes without calling Google again to delete', async () => {
    const google = fakeGoogle({ state: 'DELETE_REQUESTED', billingEnabled: false });
    const cf = cfDel();
    cf.remove(); cf.remove.mockClear();
    await runSteps(deleteSteps(), { job, google, cf, billingAccount: 'billingAccounts/B' }, noReport);
    expect(google.g.mock.calls.filter(([m]) => m === 'DELETE')).toHaveLength(0);
    expect(cf.remove).not.toHaveBeenCalled();
  });

  it('refuses the pilot without the extra tick, and odd ids always', () => {
    expect(() => checkDeletable({ workerName: 'online-tutoring', projectId: 'online-tutoring-6d71a' })).toThrow(/pilot/);
    expect(checkDeletable({ workerName: 'online-tutoring', projectId: 'online-tutoring-6d71a', pilotConfirmed: true })).toBe(true);
    expect(() => checkDeletable({ workerName: 'x', projectId: 'someone-elses-project' })).toThrow();
    expect(() => checkDeletable({ workerName: 'online-tutoring-console', projectId: 'ot-a-b' })).toThrow();
    expect(checkDeletable(job)).toBe(true);
  });
});
