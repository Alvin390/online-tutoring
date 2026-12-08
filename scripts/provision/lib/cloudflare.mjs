import { execFileSync } from 'node:child_process';

/**
 * Cloudflare through wrangler — 016Fixes / 11, 13, 14. In a workflow it uses
 * CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID; on the owner's machine,
 * wrangler's own login. Output is parsed, never echoed (secret names only).
 */
export function wranglerRunner({ cwd = process.cwd(), env = process.env } = {}) {
  // On Windows the command goes through a shell, which would split an argument at its spaces.
  const quote = (a) => (process.platform === 'win32' && a.includes(' ') ? `"${a}"` : a);
  return (args, { input } = {}) => execFileSync('npx', ['wrangler', ...args.map(quote)], {
    cwd, env: { ...env, CI: 'true' }, encoding: 'utf8', shell: process.platform === 'win32', input: input ?? '', stdio: ['pipe', 'pipe', 'pipe'],
    maxBuffer: 32 * 1024 * 1024, timeout: 5 * 60_000, killSignal: 'SIGKILL',
  });
}

const missing = (err) => /does not exist|not found|10007|workers\.api\.error\.script_not_found/i.test(`${err?.stderr ?? ''}${err?.stdout ?? ''}${err?.message ?? ''}`);

export function cloudflare(run) {
  return {
    /** The Worker's secret NAMES, or null when the Worker doesn't exist. */
    secretNames(name) {
      try {
        const out = run(['secret', 'list', '--name', name, '--format', 'json']);
        return JSON.parse(out.slice(out.indexOf('['), out.lastIndexOf(']') + 1)).map((s) => s.name);
      } catch (err) {
        if (missing(err)) return null;
        throw err;
      }
    },
    /**
     * Upload + deploy the build in ./dist with the given config; secrets in the
     * same version, tagged with its commit (the console compares it with the
     * pilot's). Returns the version id.
     */
    deploy(configPath, secretsFile, commit = (process.env.WORKERS_CI_COMMIT_SHA ?? '').slice(0, 7)) {
      const out = run(['deploy', '--config', configPath, ...(/^[0-9a-f]{7}$/.test(commit) ? ['--tag', commit] : []), ...(secretsFile ? ['--secrets-file', secretsFile] : [])]);
      return /Current Version ID:\s*([0-9a-f-]{36})/.exec(out)?.[1] ?? null;
    },
    /** The version ids of the active deployment, newest deployment first. */
    deployments(name) {
      const out = run(['deployments', 'list', '--name', name, '--json']);
      const list = JSON.parse(out.slice(out.indexOf('['), out.lastIndexOf(']') + 1));
      return list.map((d) => ({ id: d.id, created: d.created_on, versions: (d.versions ?? []).map((v) => v.version_id) }))
        .sort((a, b) => String(b.created).localeCompare(String(a.created)));
    },
    rollback(name, versionId, message) {
      run(['rollback', versionId, '--name', name, '--message', String(message ?? 'fleet rollback').replace(/[^\w .:;,()-]/g, ' '), '--yes']);
    },
    /**
     * Deletes the Worker; false when it was already gone. Existence is checked
     * first: wrangler's delete of a missing Worker can wait on a prompt.
     */
    remove(name) {
      if (this.secretNames(name) === null) return false;
      try {
        run(['delete', name, '--force'], { input: 'y\n' });
        return true;
      } catch (err) {
        if (missing(err)) return false;
        throw err;
      }
    },
  };
}
