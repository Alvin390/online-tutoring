import { readRegistry } from './registry.js';
import { readSettings } from './digest.js';
import { signedPost } from './schoolCall.js';
import { adoptFromSchools, readAdopted, removeLearned as removeLearnedKv } from './novaLearn.js';

/**
 * Nova's share of the free Workers AI pool — 021Fixes / 07.
 *
 * Every school's Nova draws on ONE pool of neurons a day (the Cloudflare
 * account's). The console splits it by package each night, hands what busy
 * schools could use in the afternoon, and tells the owner when the pool keeps
 * running out. Each school reports through its signed /api/platform/nova.
 *
 * The console has ONE cron trigger (the free plan allows 5 per account, one
 * per school plus the console), so its jobs share one expression and the
 * time picks the job. Every run makes at most one call per school, which
 * keeps it inside a run's subrequest limit at the registry's 50 schools:
 *   00:00 UTC  nova-collect            yesterday's figures from each school
 *   00:05 UTC  nova-share              today's shares (the day resets at 00:00 UTC)
 *   04:00 UTC  digest                  the owner's morning email (07:00 Nairobi)
 *   11:00 UTC  nova-afternoon-collect  today's use so far (14:00 Nairobi)
 *   11:05 UTC  nova-afternoon-share    the unused part to schools at 80% or more
 */
export const CONSOLE_CRON = '0,5 0,4,11 * * *';

const JOBS = {
  '0:0': 'nova-collect', '0:5': 'nova-share', '4:0': 'digest',
  '11:0': 'nova-afternoon-collect', '11:5': 'nova-afternoon-share',
};

/** The job for a run at `t` (ms); null for a slot with no job (04:05). */
export function jobAt(t) {
  const d = new Date(t);
  const m = d.getUTCMinutes();
  const slot = m < 5 ? 0 : m < 10 ? 5 : null;
  return slot == null ? null : JOBS[`${d.getUTCHours()}:${slot}`] ?? null;
}

const PATH = '/api/platform/nova';
const DAY_MS = 86_400_000;
const KEEP_SECONDS = 40 * 86_400;
const TIER_WEIGHT = { bronze: 1, silver: 2, gold: 3 };
const FIGURES = ['questions', 'aiAnswers', 'writtenAnswers', 'neurons', 'up', 'down', 'mismatch', 'cooldowns', 'unanswered'];
/** "Ran out early": the pool emptied before 18:00 Nairobi (15:00 UTC). */
const EARLY_HOUR_UTC = 15;

const utcDate = (t) => new Date(t).toISOString().slice(0, 10);
const poolOf = (env) => Math.max(0, Number(env.NOVA_DAILY_NEURONS) || 9000);
const readySchools = async (env, schools) => (schools ?? await readRegistry(env.CONSOLE_KV)).filter((s) => s.status === 'ready');
const defaultPost = (s, env, path, body) => signedPost(s, env, path, body);
const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** A school's weight from its collect answer: 0 when locked or Nova is off. */
export function weightOf(rec) {
  if (!rec || rec.locked || !rec.novaOn) return 0;
  return TIER_WEIGHT[String(rec.plan ?? '').toLowerCase()] ?? 1;
}

/** Split `poolNeurons` by weight: floor each, the remainder to the heaviest. */
export function computeShares({ schools, poolNeurons }) {
  const out = Object.fromEntries(schools.map((s) => [s.id, 0]));
  const total = schools.reduce((a, s) => a + Math.max(0, s.weight), 0);
  if (total <= 0 || poolNeurons <= 0) return out;
  let given = 0;
  for (const s of schools) {
    out[s.id] = Math.floor((poolNeurons * Math.max(0, s.weight)) / total);
    given += out[s.id];
  }
  const heaviest = schools.reduce((h, s) => (s.weight > h.weight ? s : h));
  out[heaviest.id] += Math.floor(poolNeurons) - given;
  return out;
}

/**
 * The afternoon: what is left of the pool (pool − all used so far) goes, by
 * weight, to the schools that have used 80% or more of their share.
 */
export function computeLeftovers({ used, shares, weights, poolNeurons }) {
  const left = Math.floor(poolNeurons - Object.values(used).reduce((a, v) => a + n(v), 0));
  if (left <= 0) return {};
  const busy = Object.keys(shares).filter((id) => shares[id] > 0 && n(used[id]) >= 0.8 * shares[id] && (weights[id] ?? 0) > 0);
  if (busy.length === 0) return {};
  return computeShares({ schools: busy.map((id) => ({ id, weight: weights[id] })), poolNeurons: left });
}

/** 00:00 UTC: yesterday's figures from every school, kept in KV; then the weekly alert. */
export async function runNovaCollect(env, { post = defaultPost, now = Date.now(), schools, send } = {}) {
  const date = utcDate(now - DAY_MS);
  const list = await readySchools(env, schools);
  const record = { date, schools: {}, failed: [], total: Object.fromEntries(FIGURES.map((k) => [k, 0])), ranOutEarly: false };
  const answered = [];
  const earlyBefore = Date.parse(`${date}T${String(EARLY_HOUR_UTC).padStart(2, '0')}:00:00Z`);
  for (const s of list) {
    const r = await post(s, env, PATH, { action: 'collect', date }).catch(() => ({ ok: false }));
    if (!r?.ok || !r.body) { record.failed.push(s.id); continue; }
    const b = r.body;
    answered.push({ schoolId: s.id, body: b });
    const row = { name: s.name, plan: b.plan ?? null, locked: b.locked === true, novaOn: b.novaOn === true, poolEmptyAt: typeof b.poolEmptyAt === 'number' ? b.poolEmptyAt : null, gaps: Array.isArray(b.gaps) ? b.gaps.slice(0, 20) : [] };
    for (const k of FIGURES) { row[k] = n(b[k]); record.total[k] += row[k]; }
    row.weight = weightOf(row);
    if (row.poolEmptyAt && row.poolEmptyAt < earlyBefore) record.ranOutEarly = true;
    record.schools[s.id] = row;
  }
  await env.CONSOLE_KV.put(`nova:day:${date}`, JSON.stringify(record), { expirationTtl: KEEP_SECONDS });
  // 08: the wordings 3 teachers taught, for the 00:05 setDay.
  const learned = await adoptFromSchools(env.CONSOLE_KV, answered, now);
  const alert = await sendWeeklyAlert(env, { now, send }).catch(() => ({ sent: false, reason: 'error' }));
  return { date, collected: Object.keys(record.schools).length, failed: record.failed, learned: learned.learnedWords.length, alert };
}

/** 00:05 UTC: today's shares, from what each school told the console at 00:00. */
export async function runNovaShare(env, { post = defaultPost, now = Date.now(), schools } = {}) {
  const date = utcDate(now);
  const yesterday = await env.CONSOLE_KV.get(`nova:day:${utcDate(now - DAY_MS)}`, 'json');
  const list = await readySchools(env, schools);
  // A school not reached at midnight gets no call: it keeps its own default
  // share for the day instead of a 0 it didn't earn.
  const known = list.filter((s) => yesterday?.schools?.[s.id]);
  const skipped = list.filter((s) => !yesterday?.schools?.[s.id]).map((s) => s.id);
  const weights = Object.fromEntries(known.map((s) => [s.id, yesterday.schools[s.id].weight ?? 0]));
  const shares = computeShares({ schools: known.map((s) => ({ id: s.id, weight: weights[s.id] })), poolNeurons: poolOf(env) });
  await env.CONSOLE_KV.put(`nova:shares:${date}`, JSON.stringify({ date, shares, weights }), { expirationTtl: KEEP_SECONDS });
  const { learnedWords } = await readAdopted(env.CONSOLE_KV);
  let set = 0;
  const failed = [];
  for (const s of known) {
    const r = await post(s, env, PATH, { action: 'setDay', date, shareNeurons: shares[s.id], learnedWords }).catch(() => ({ ok: false }));
    if (r?.ok) set += 1; else failed.push(s.id);
  }
  return { date, set, failed, skipped };
}

/** 11:00 UTC (14:00 Nairobi): today's use so far. */
export async function runNovaAfternoonCollect(env, { post = defaultPost, now = Date.now(), schools } = {}) {
  const date = utcDate(now);
  const used = {};
  const failed = [];
  for (const s of await readySchools(env, schools)) {
    const r = await post(s, env, PATH, { action: 'collect', date }).catch(() => ({ ok: false }));
    if (r?.ok && r.body) used[s.id] = n(r.body.neurons); else failed.push(s.id);
  }
  await env.CONSOLE_KV.put(`nova:afternoon:${date}`, JSON.stringify({ date, used }), { expirationTtl: KEEP_SECONDS });
  return { date, collected: Object.keys(used).length, failed };
}

/** 11:05 UTC: the unused part of the pool to the busy schools. */
export async function runNovaAfternoonShare(env, { post = defaultPost, now = Date.now(), schools } = {}) {
  const date = utcDate(now);
  const [sharesRec, usedRec] = await Promise.all([
    env.CONSOLE_KV.get(`nova:shares:${date}`, 'json'),
    env.CONSOLE_KV.get(`nova:afternoon:${date}`, 'json'),
  ]);
  if (!sharesRec || !usedRec) return { date, handedOut: 0, reason: 'no_figures' };
  const extra = computeLeftovers({ used: usedRec.used, shares: sharesRec.shares, weights: sharesRec.weights ?? {}, poolNeurons: poolOf(env) });
  const byId = new Map((await readySchools(env, schools)).map((s) => [s.id, s]));
  let handedOut = 0;
  const failed = [];
  for (const [id, extraNeurons] of Object.entries(extra)) {
    const s = byId.get(id);
    if (!s || extraNeurons <= 0) continue;
    const r = await post(s, env, PATH, { action: 'addShare', date, extraNeurons }).catch(() => ({ ok: false }));
    if (r?.ok) handedOut += extraNeurons; else failed.push(id);
  }
  return { date, handedOut, given: extra, failed };
}

/** The owner's alert: the pool ran out before 18:00 on 3+ of the last 7 days; at most weekly. */
export function novaAlertFor({ days, lastAlertAt, now, bySchool = [] }) {
  if (lastAlertAt && now - lastAlertAt < 7 * DAY_MS) return null;
  const early = Object.entries(days).filter(([date, d]) => d?.ranOutEarly && Date.parse(`${date}T00:00:00Z`) >= now - 8 * DAY_MS).length;
  if (early < 3) return null;
  const subject = `Nova ran out before 6 pm on ${early} days this week`;
  const text = [
    `Nova used up its free daily AI allowance before 6 pm (Nairobi) on ${early} of the last 7 days.`,
    'When that happens, teachers still get answers, but from the written notes only, until midnight UTC (3 am).',
    '',
    "Cloudflare's Workers Paid plan ($5/month) removes the daily limit.",
    ...(bySchool.length ? ['', 'Use by school over those days (neurons):', ...bySchool.map((r) => `- ${r.name}: ${r.neurons.toLocaleString('en-US')}`)] : []),
    '',
    'This email is sent at most once a week.',
  ].join('\n');
  return { subject, text };
}

async function gmailSend(message) {
  const { sendGmail, gmailConfigured } = await import('../../api/_lib/gmail.js');
  if (!gmailConfigured()) throw new Error('Gmail is not set up on the console (GMAIL_* secrets).');
  return sendGmail(message);
}

async function sendWeeklyAlert(env, { now, send = gmailSend }) {
  const { digestTo } = await readSettings(env.CONSOLE_KV);
  if (!digestTo) return { sent: false, reason: 'no_recipient' };
  const dates = Array.from({ length: 7 }, (_, i) => utcDate(now - (i + 1) * DAY_MS));
  const recs = await Promise.all(dates.map((d) => env.CONSOLE_KV.get(`nova:day:${d}`, 'json')));
  const days = Object.fromEntries(dates.map((d, i) => [d, recs[i] ?? null]));
  const last = await env.CONSOLE_KV.get('nova:alert:last');
  const totals = new Map();
  for (const r of recs) for (const row of Object.values(r?.schools ?? {})) totals.set(row.name, (totals.get(row.name) ?? 0) + n(row.neurons));
  const bySchool = [...totals].map(([name, neurons]) => ({ name, neurons })).sort((a, b) => b.neurons - a.neurons);
  const alert = novaAlertFor({ days, lastAlertAt: last ? Number(last) : null, now, bySchool });
  if (!alert) return { sent: false, reason: 'not_needed' };
  await env.CONSOLE_KV.put('nova:alert:last', String(now));
  try {
    await send({ to: digestTo, ...alert });
    return { sent: true };
  } catch (err) {
    await env.CONSOLE_KV.delete('nova:alert:last').catch(() => {});
    console.error(JSON.stringify({ level: 'error', msg: 'Nova alert not sent', error: String(err?.message ?? err).slice(0, 200) }));
    return { sent: false, reason: 'send_failed' };
  }
}

/** The console's scheduled run: the job for this time. Never throws. */
export async function runScheduled(env, scheduledTime, { runDigest }) {
  const job = jobAt(scheduledTime);
  const jobs = {
    digest: () => runDigest(env),
    'nova-collect': () => runNovaCollect(env, { now: scheduledTime }),
    'nova-share': () => runNovaShare(env, { now: scheduledTime }),
    'nova-afternoon-collect': () => runNovaAfternoonCollect(env, { now: scheduledTime }),
    'nova-afternoon-share': () => runNovaAfternoonShare(env, { now: scheduledTime }),
  };
  if (!job) return { job: null };
  try {
    return { job, ...(await jobs[job]()) };
  } catch (err) {
    return { job, error: String(err?.message ?? err).slice(0, 200) };
  }
}

/**
 * The console page's Nova section: per school, yesterday and the last 7 days,
 * from the nightly `nova:day:*` records. `flag` is the "switch model" signal
 * (PLAN: "the 👎 rate stays above 1 in 10"): 👎 on more than 1 answer in 10,
 * over 30 or more answers in the 7 days.
 */
export function novaSummary({ days, shares, now, pool }) {
  const yesterday = utcDate(now - DAY_MS);
  const recs = Object.values(days).filter(Boolean);
  const blank = () => ({ questions: 0, answers: 0, aiAnswers: 0, writtenAnswers: 0, neurons: 0, up: 0, down: 0, mismatch: 0, unanswered: 0 });
  const add = (into, r) => {
    for (const k of ['questions', 'aiAnswers', 'writtenAnswers', 'neurons', 'up', 'down', 'mismatch', 'unanswered']) into[k] += n(r[k]);
    into.answers += n(r.aiAnswers) + n(r.writtenAnswers);
  };
  const by = new Map();
  for (const rec of recs) {
    for (const [id, r] of Object.entries(rec.schools ?? {})) {
      const row = by.get(id) ?? { id, name: r.name, yesterday: blank(), week: blank() };
      add(row.week, r);
      if (rec.date === yesterday) {
        add(row.yesterday, r);
        row.name = r.name;
        const share = shares[yesterday]?.shares?.[id];
        row.yesterday.sharePct = share > 0 ? Math.round((100 * n(r.neurons)) / share) : null;
      }
      by.set(id, row);
    }
  }
  const rows = [...by.values()].map((row) => {
    const { answers, down } = row.week;
    row.week.downRate = answers > 0 ? Math.round((100 * down) / answers) : 0;
    row.flag = answers >= 30 && down / answers > 0.1;
    return row;
  }).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const yesterdayNeurons = Math.round(n(days[yesterday]?.total?.neurons) || rows.reduce((a, r) => a + r.yesterday.neurons, 0));
  return { yesterday, pool, yesterdayNeurons, earlyDays: recs.filter((r) => r.ranOutEarly).length, daysWithFigures: recs.length, rows };
}

/** The console's Remove on a learned wording (08). */
export const removeLearned = (env, pair) => removeLearnedKv(env.CONSOLE_KV, pair);

/** GET /api/nova: the summary over the last 7 nights' records. */
export async function readNovaSummary(env, now = Date.now()) {
  const dates = Array.from({ length: 7 }, (_, i) => utcDate(now - (i + 1) * DAY_MS));
  const [dayRecs, shareRecs] = await Promise.all([
    Promise.all(dates.map((d) => env.CONSOLE_KV.get(`nova:day:${d}`, 'json'))),
    Promise.all(dates.slice(0, 1).map((d) => env.CONSOLE_KV.get(`nova:shares:${d}`, 'json'))),
  ]);
  const days = Object.fromEntries(dates.map((d, i) => [d, dayRecs[i] ? { ...dayRecs[i], date: d } : null]));
  return { ...novaSummary({ days, shares: { [dates[0]]: shareRecs[0] }, now, pool: poolOf(env) }), learned: await readAdopted(env.CONSOLE_KV), forClaude: forClaude(days) };
}

// The console's own masking, the same as the schools' (api/_lib/nova/redact.js).
const MASKS = [
  [/[^\s@]+@[^\s@]+\.[^\s@]+/g, '[email]'],
  [/\b(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{10}\b/g, '[code]'],
  [/\+?\d(?:[\s-]?\d){5,}/g, '[number]'],
];
const mask = (s) => MASKS.reduce((t, [re, to]) => t.replace(re, to), String(s ?? ''));

/**
 * "Copy for Claude" (08): the past week's unanswered questions across the
 * schools, for the owner to paste to Claude, who adds the notes. Each night
 * lists a school's all-time top questions, so a question counts once per
 * school at its latest count (never summed over nights).
 */
export function forClaude(days, { limit = 60 } = {}) {
  const latest = new Map();
  const recs = Object.values(days).filter(Boolean).sort((a, b) => String(a.date).localeCompare(String(b.date)));
  for (const rec of recs) {
    for (const [id, row] of Object.entries(rec.schools ?? {})) {
      for (const g of row.gaps ?? []) latest.set(`${id}|${g.sample}|${g.reason}`, { ...g, school: row.name });
    }
  }
  const items = [...latest.values()].sort((a, b) => n(b.count) - n(a.count)).slice(0, limit);
  return [
    "Nova: questions it couldn't answer, last 7 days (most asked first).",
    'Please add notes for the ones the app can do, and tell me which need my ruling or are not features yet.',
    '',
    ...(items.length ? items.map((g) => `- "${mask(g.sample)}" · ${n(g.count)} time${n(g.count) === 1 ? '' : 's'} · ${g.school} · ${g.tab ?? 'any page'} · ${g.reason ?? 'unanswered'}`) : ['(none)']),
  ].join('\n');
}
