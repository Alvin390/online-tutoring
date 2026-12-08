// 016Fixes / 11, 13 — build this checkout exactly as Workers Builds builds the
// pilot: the same VITE_* and SENTRY_* values (BUILD_ENV, a JSON GitHub secret),
// the same commit stamp. Then say whether the entry file is byte-for-byte the
// pilot's (same name = same content hash).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mask, log } from './lib/runtime.mjs';
import { PILOT_URL } from './lib/pilotCommit.mjs';

const raw = JSON.parse(process.env.BUILD_ENV || '{}');
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('VITE_') && !k.startsWith('SENTRY_')));
for (const [k, v] of Object.entries(raw)) {
  if (!/^(VITE|SENTRY)_[A-Z0-9_]+$/.test(k)) throw new Error(`BUILD_ENV: unexpected name ${k}`);
  env[k] = String(v);
  if (k.startsWith('SENTRY_AUTH') || k === 'VITE_SENTRY_DSN') mask(v);
}
if (!process.env.WORKERS_CI_COMMIT_SHA) throw new Error('WORKERS_CI_COMMIT_SHA is required');
env.WORKERS_CI_BRANCH = 'master';
execFileSync('npx', ['vite', 'build', '--logLevel', 'warn'], { env, stdio: 'inherit', shell: process.platform === 'win32' });
execFileSync('node', ['scripts/stripSourceMaps.js', 'dist'], { env, stdio: 'inherit' });
const mine = /\/assets\/index-[A-Za-z0-9_-]+\.js/.exec(readFileSync('dist/index.html', 'utf8'))?.[0];
let pilot = null;
try { pilot = /\/assets\/index-[A-Za-z0-9_-]+\.js/.exec(await (await fetch(`${PILOT_URL}/`)).text())?.[0]; } catch { /* offline */ }
log(`built ${process.env.WORKERS_CI_COMMIT_SHA.slice(0, 7)}: entry ${mine}; the pilot serves ${pilot ?? '(unknown)'}; same build: ${mine === pilot ? 'yes' : 'NO'}`);
if (process.env.REQUIRE_SAME_BUILD === 'true' && mine !== pilot) { console.error('the build differs from the pilot\'s'); process.exit(1); }
