/**
 * Which version a school runs — 016Fixes / 13. Cloudflare's version ids differ
 * for every Worker, so the workflows tag each school's version with the commit
 * it was built from, and the console compares that with the commit the pilot
 * serves. (Not the built file's name: the same commit built on GitHub and on
 * Cloudflare comes out with different content hashes.)
 */
import { isPilot } from './registry.js';
import { pilotCommit } from '../../scripts/provision/lib/pilotCommit.mjs';

export async function pilotsCommit({ fetchImpl = (...a) => fetch(...a), timeoutMs = 5000 } = {}) {
  const timed = (url) => fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
  try { return (await pilotCommit({ fetchImpl: timed })).commit.slice(0, 7); } catch { return null; }
}

/** Marks the schools whose commit is known and is not the pilot's. */
export function markBehind(rows, schools, commit) {
  return rows.map((r, i) => ({ ...r, behind: Boolean(commit && !isPilot(schools[i]) && /^[0-9a-f]{7}$/.test(r.version ?? '') && r.version !== commit) }));
}
