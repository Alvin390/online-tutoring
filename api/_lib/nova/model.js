/**
 * The one provider seam — 021Fixes / 04. Workers AI today (the AI binding);
 * another provider later is a new branch here and nothing else. Never
 * throws: every failure is a reason, and the caller falls back to the
 * written answer. No retry.
 */
export const MODEL_TIMEOUT_MS = 12_000;

/**
 * @returns {Promise<{ ok: true, json: object, neurons: number }
 *   | { ok: false, reason: 'ai_off'|'pool_empty'|'timeout'|'bad_json'|'error', code?: string, neurons: number }>}
 */
export async function askModel(ai, { model, options = {}, system, messages, schema, maxTokens = 400, timeoutMs = MODEL_TIMEOUT_MS }) {
  if (typeof ai?.run !== 'function' || !model) return { ok: false, reason: 'ai_off', neurons: 0 };
  let timer;
  let result;
  try {
    result = await Promise.race([
      ai.run(model, {
        messages: [{ role: 'system', content: system }, ...messages],
        response_format: { type: 'json_schema', json_schema: schema },
        max_tokens: maxTokens,
        ...options,
      }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new TimeoutError()), timeoutMs); }),
    ]);
  } catch (err) {
    return failure(err);
  } finally {
    clearTimeout(timer);
  }
  const neurons = Number(result?.usage?.neurons) || 0;
  const json = parse(result);
  return json ? { ok: true, json, neurons } : { ok: false, reason: 'bad_json', neurons };
}

class TimeoutError extends Error {}

function failure(err) {
  if (err instanceof TimeoutError) return { ok: false, reason: 'timeout', neurons: 0 };
  const message = String(err?.message ?? err);
  // Cloudflare's daily free allocation: code 4006 (phase 00).
  if (/(^|\D)4006(\D|$)/.test(message) || (/neurons?/i.test(message) && /allocation/i.test(message))) {
    return { ok: false, reason: 'pool_empty', neurons: 0 };
  }
  const code = message.match(/^\D*?(\d{4}):/)?.[1];
  return { ok: false, reason: 'error', ...(code ? { code } : {}), neurons: 0 };
}

function parse(result) {
  const direct = result?.response;
  if (direct && typeof direct === 'object') return direct;
  const text = result?.choices?.[0]?.message?.content ?? (typeof direct === 'string' ? direct : '');
  if (typeof text !== 'string' || !text.trim()) return null;
  const body = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    const json = JSON.parse(body);
    return json && typeof json === 'object' && !Array.isArray(json) ? json : null;
  } catch {
    return null;
  }
}
