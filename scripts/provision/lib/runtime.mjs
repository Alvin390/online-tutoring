import { execSync, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { writeFileSync, unlinkSync, mkdtempSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { googleAccessToken, googleClient } from './google.mjs';
import { cloudflare, wranglerRunner } from './cloudflare.mjs';

/**
 * What the entry scripts share — 016Fixes / 11, 13, 14. Reads its settings
 * from the environment (GitHub secrets in a workflow). Prints nothing secret:
 * in GitHub Actions every secret value is also masked (::add-mask::).
 */
export const inActions = () => process.env.GITHUB_ACTIONS === 'true';

export function mask(...values) {
  if (!inActions()) return;
  for (const v of values) {
    for (const line of String(v ?? '').split(/\r?\n/)) if (line.trim().length >= 6) process.stdout.write(`::add-mask::${line.trim()}\n`);
  }
}

export const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

/** The Firebase CLI's public OAuth client (the one `firebase login:ci` tokens belong to). */
function firebaseCliClient() {
  const root = execSync('npm root -g', { encoding: 'utf8' }).trim();
  const api = createRequire(join(root, 'firebase-tools', 'package.json'))('./lib/api.js');
  return { clientId: api.clientId(), clientSecret: api.clientSecret() };
}

export async function google() {
  const token = await googleAccessToken({ refreshToken: process.env.GOOGLE_REFRESH_TOKEN, ...firebaseCliClient() });
  mask(token);
  return googleClient(token);
}

export function cf(cwd = process.cwd()) {
  return cloudflare(wranglerRunner({ cwd }));
}

/**
 * `firebase deploy` of this checkout's firestore + storage rules and indexes,
 * signed in with the owner's login as an `authorized_user` credential file
 * (temporary, private) and an EMPTY CLI config, so no stored login on the
 * machine is ever used: the same path on a laptop as in GitHub Actions.
 */
export function firebaseDeploy(projectId, cwd = process.cwd()) {
  if (!/^ot-[a-z0-9-]+$/.test(projectId)) throw new Error(`refusing to deploy rules to ${projectId}`);
  const dir = mkdtempSync(join(tmpdir(), 'ot-adc-'));
  const adc = join(dir, 'adc.json');
  const { clientId, clientSecret } = firebaseCliClient();
  writeFileSync(adc, JSON.stringify({ type: 'authorized_user', client_id: clientId, client_secret: clientSecret, refresh_token: process.env.GOOGLE_REFRESH_TOKEN }), { mode: 0o600 });
  try {
    execFileSync('firebase', ['deploy', '--only', 'firestore,storage', '--project', projectId, '--non-interactive'], {
      cwd, shell: process.platform === 'win32', stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8',
      env: { ...process.env, GOOGLE_APPLICATION_CREDENTIALS: adc, XDG_CONFIG_HOME: dir, FIREBASE_TOKEN: '' },
    });
  } catch (err) {
    const why = `${err.stderr ?? ''}${String.fromCharCode(10)}${err.stdout ?? ''}`.split(String.fromCharCode(10)).filter((l) => /Error|error:/.test(l)).slice(0, 3).join(' ');
    throw new Error(`rules deploy failed: ${why || 'see the workflow log'}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A private temp file for `wrangler deploy --secrets-file`; the caller removes it. */
export function writeSecretsFile(secrets) {
  const dir = mkdtempSync(join(tmpdir(), 'ot-secrets-'));
  const path = join(dir, 'secrets.json');
  writeFileSync(path, JSON.stringify(secrets), { mode: 0o600 });
  try { chmodSync(path, 0o600); } catch { /* Windows */ }
  for (const v of Object.values(secrets)) mask(v);
  return path;
}
export function removeFile(path) { try { unlinkSync(path); } catch { /* gone */ } }

export function sharedEnv() {
  const raw = process.env.SCHOOL_SHARED_ENV ?? '';
  if (!raw) return {};
  const parsed = JSON.parse(raw);
  for (const v of Object.values(parsed)) mask(v);
  return parsed;
}

/** A new key for the project's firebase-adminsdk service account (the Worker's credential). */
export async function makeSaKey(g, projectId) {
  const list = await g('GET', `https://iam.googleapis.com/v1/projects/${projectId}/serviceAccounts`, undefined, { quota: projectId });
  const sa = (list.accounts ?? []).find((a) => a.email.startsWith('firebase-adminsdk'));
  if (!sa) throw new Error('the project has no firebase-adminsdk service account yet');
  const key = await g('POST', `https://iam.googleapis.com/v1/${sa.name}/keys`, { privateKeyType: 'TYPE_GOOGLE_CREDENTIALS_FILE' }, { quota: projectId });
  const json = Buffer.from(key.privateKeyData, 'base64').toString('utf8');
  const parsed = JSON.parse(json);
  if (parsed.project_id !== projectId) throw new Error('the key is for another project');
  mask(parsed.private_key_id, ...String(parsed.private_key).split('\n'));
  return JSON.stringify(parsed);
}
