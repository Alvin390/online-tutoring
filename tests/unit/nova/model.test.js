// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { askModel } from '../../../api/_lib/nova/model.js';

/**
 * 021Fixes / 04: the one provider seam. Shapes are the real Workers AI replies
 * recorded in phase 00 (plan/logs/shape-*.json), cut down.
 */
const chat = (content, neurons = 1.39) => ({ object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content } }], usage: { prompt_tokens: 20, completion_tokens: 15, neurons } });
const ai = (fn) => ({ run: async (model, input) => fn(model, input) });
const args = { model: '@cf/x', system: 'sys', messages: [{ role: 'user', content: 'q' }], schema: { type: 'object' } };

describe('askModel', () => {
  it('returns the parsed JSON and the real neurons', async () => {
    let seen;
    const r = await askModel(ai((m, input) => { seen = { m, input }; return chat('{"intent":"how_to"}'); }), { ...args, options: { chat_template_kwargs: { enable_thinking: false } } });
    expect(r).toEqual({ ok: true, json: { intent: 'how_to' }, neurons: 1.39 });
    expect(seen.m).toBe('@cf/x');
    expect(seen.input.messages[0]).toEqual({ role: 'system', content: 'sys' });
    expect(seen.input.response_format.type).toBe('json_schema');
    expect(seen.input.chat_template_kwargs).toEqual({ enable_thinking: false });
  });
  it('accepts a model that hands back a parsed object, and fenced JSON', async () => {
    expect((await askModel(ai(() => ({ response: { intent: 'where' } })), args)).json).toEqual({ intent: 'where' });
    expect((await askModel(ai(() => chat('```json\n{"intent":"x"}\n```')), args)).json).toEqual({ intent: 'x' });
  });
  it('maps every failure to a reason, never a throw', async () => {
    expect(await askModel(null, args)).toMatchObject({ ok: false, reason: 'ai_off' });
    expect(await askModel(ai(() => chat('')), args)).toMatchObject({ ok: false, reason: 'bad_json' });
    expect(await askModel(ai(() => chat('{"intent": "how_to"')), args)).toMatchObject({ ok: false, reason: 'bad_json' });
    expect(await askModel(ai(() => { throw new Error('4006: you have used up your daily free allocation of 10,000 neurons'); }), args)).toMatchObject({ ok: false, reason: 'pool_empty' });
    expect(await askModel(ai(() => { throw new Error('AiError: neurons allocation exceeded'); }), args)).toMatchObject({ ok: false, reason: 'pool_empty' });
    expect(await askModel(ai(() => { throw new Error('5028: @cf/x was deprecated on 2026-11-20'); }), args)).toMatchObject({ ok: false, reason: 'error', code: '5028' });
    expect(await askModel(ai(() => new Promise(() => {})), { ...args, timeoutMs: 20 })).toMatchObject({ ok: false, reason: 'timeout' });
  });
  it('counts neurons even when the JSON is broken (they were spent)', async () => {
    expect(await askModel(ai(() => chat('not json', 2.5)), args)).toMatchObject({ ok: false, reason: 'bad_json', neurons: 2.5 });
  });
});
