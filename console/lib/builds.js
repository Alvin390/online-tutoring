/**
 * Which build a school serves — 016Fixes / 13. Cloudflare's version ids differ
 * for every Worker, so the console compares the built entry file's name (its
 * content hash) with the pilot's: the same name is the same build.
 */
import { isPilot } from './registry.js';

const SERVING = new Set(['ready', 'suspended']);

export async function buildOf(school, { fetchImpl = (...a) => fetch(...a), timeoutMs = 5000 } = {}) {
  if (!SERVING.has(school.status)) return null;
  try {
    const res = await fetchImpl(`${school.url}/`, { signal: AbortSignal.timeout(timeoutMs) });
    return /\/assets\/(index-[A-Za-z0-9_-]+)\.js/.exec(await res.text())?.[1] ?? null;
  } catch { return null; }
}

/** Marks the rows whose build is known and is not the pilot's. */
export function markBehind(rows, schools, builds) {
  const at = schools.findIndex((s) => isPilot(s));
  const pilot = at >= 0 ? builds[at] : null;
  return rows.map((r, i) => ({ ...r, behind: Boolean(pilot && builds[i] && builds[i] !== pilot) }));
}
