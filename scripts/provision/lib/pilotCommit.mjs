/**
 * The commit the pilot serves — 016Fixes / 11, 13. New schools and fleet
 * releases build THAT commit, so every school runs what the pilot runs. Read
 * from the pilot's monitoring chunk (the release name: f("2.0.0","22292c7")).
 */
export const PILOT_URL = 'https://online-tutoring.alvinkariuki07.workers.dev';

export async function pilotCommit({ url = PILOT_URL, fetchImpl = (...a) => fetch(...a) } = {}) {
  const page = await (await fetchImpl(`${url}/`)).text();
  const entry = /\/assets\/index-[A-Za-z0-9_-]+\.js/.exec(page)?.[0];
  if (!entry) throw new Error('the pilot page has no entry script');
  const main = await (await fetchImpl(`${url}${entry}`)).text();
  const mon = /assets\/monitoring-[A-Za-z0-9_-]+\.js/.exec(main)?.[0];
  if (!mon) throw new Error('the pilot has no monitoring chunk');
  const chunk = await (await fetchImpl(`${url}/${mon}`)).text();
  const commit = /release:[A-Za-z_$][\w$]*\("[^"]+","([0-9a-f]{7,40})"\)/.exec(chunk)?.[1];
  if (!commit) throw new Error('the pilot build carries no commit');
  return { commit, entry };
}
