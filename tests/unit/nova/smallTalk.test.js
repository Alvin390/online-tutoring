// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { smallTalkKind, smallTalkReply, capabilitiesFor } from '../../../api/_lib/nova/smallTalk.js';
import { FORBIDDEN_TOPICS } from '../../../nova/brain/text.js';
import { DEFAULT_PLANS } from '../../../api/_lib/plans.js';

/**
 * 021Fixes / 04 (owner 29): a greeting, "who are you / what can you do" and
 * thanks are never off-topic. Written replies, no AI, 0 neurons.
 */
const words = (t) => t.split(/\s+/).filter(Boolean).length;
const ctx = (over = {}) => ({ plan: DEFAULT_PLANS.gold, flags: { 'fees.enabled': true }, lang: 'en', nairobiHour: 9, locked: false, shipped: 'A', ...over });

describe('smallTalkKind', () => {
  it.each(['hi', 'Hello Nova!', 'good morning 👋', 'habari', 'habari za jioni mwalimu', 'niaje', 'mambo vipi', 'Hey there', 'how are you', 'Hi Nova, how are you doing?', 'sasa', 'hujambo'])('greeting: %s', (t) => {
    expect(smallTalkKind(t)).toBe('greeting');
  });
  it.each(['hi how do I block a student', 'hello where is the zoom link', 'good morning, nimeshindwa kuona link', 'hi, is Brian blocked?'])('a question with a greeting is a question: %s', (t) => {
    expect(smallTalkKind(t)).toBe(null);
  });
  it.each(['who are you?', 'what can you do', 'Hi Nova, what can you do?', 'wewe ni nani', 'unaweza kufanya nini', 'help', 'what is nova', 'are you a robot?', 'how can you help me', 'unaweza kunisaidia aje', 'what can I ask you'])('about: %s', (t) => {
    expect(smallTalkKind(t)).toBe('about');
  });
  it.each(['what can you do about fees', 'help me block a student', 'who are you sending sms to'])('a real question is not about Nova: %s', (t) => {
    expect(smallTalkKind(t)).toBe(null);
  });
  it.each(['asante sana', 'thanks!', 'Thank you Nova', 'ok thanks', 'sawa asante'])('thanks: %s', (t) => {
    expect(smallTalkKind(t)).toBe('thanks');
  });
  it('ignores empty text', () => {
    expect(smallTalkKind('')).toBe(null);
    expect(smallTalkKind('   ?? ')).toBe(null);
  });
});

describe('what Nova says it can do', () => {
  it('follows the plan and what has shipped (release A)', () => {
    const bronze = capabilitiesFor({ plan: DEFAULT_PLANS.bronze, flags: {}, shipped: 'A', lang: 'en' });
    expect(bronze).toHaveLength(3);
    expect(bronze.join(' ')).not.toMatch(/owe/i);
    const gold = capabilitiesFor({ plan: DEFAULT_PLANS.gold, flags: { 'fees.enabled': true }, shipped: 'A', lang: 'en' });
    expect(gold.join(' ')).toMatch(/what they owe/i);
    expect(gold.join(' ')).not.toMatch(/show you around|tasks/i);
  });
  it('adds tours in release B for Silver, and one plan line for Bronze', () => {
    expect(capabilitiesFor({ plan: DEFAULT_PLANS.silver, flags: {}, shipped: 'B', lang: 'en' }).join(' ')).toMatch(/show you around/i);
    const r = smallTalkReply('about', ctx({ plan: DEFAULT_PLANS.bronze, flags: {}, shipped: 'B' }));
    expect(r.text).not.toMatch(/^\d\. .*show you around/m);
    expect(r.text.match(/Silver/g)).toHaveLength(1);
  });
  it('makes no plan pitch in release A, where every plan has every capability', () => {
    expect(smallTalkReply('about', ctx({ plan: DEFAULT_PLANS.bronze, flags: {} })).text).not.toMatch(/Silver|Gold/);
  });
});

describe('smallTalkReply', () => {
  it('greets back by the time of day in Nairobi, with starter questions', () => {
    expect(smallTalkReply('greeting', ctx({ nairobiHour: 8 })).text).toMatch(/^Good morning!/);
    expect(smallTalkReply('greeting', ctx({ nairobiHour: 14 })).text).toMatch(/^Good afternoon!/);
    expect(smallTalkReply('greeting', ctx({ nairobiHour: 19 })).text).toMatch(/^Good evening!/);
    const r = smallTalkReply('greeting', ctx());
    expect(r).toMatchObject({ type: 'greeting', starters: 'tab' });
    expect(r.text).toMatch(/Nova/);
  });
  it('answers Swahili in Swahili', () => {
    expect(smallTalkReply('greeting', ctx({ lang: 'sw', nairobiHour: 19 })).text).toMatch(/^Habari za jioni!/);
    expect(smallTalkReply('about', ctx({ lang: 'sw' })).text).toMatch(/Mimi ni Nova/);
    expect(smallTalkReply('thanks', ctx({ lang: 'sw' })).text).toMatch(/^Karibu sana!/);
  });
  it('tells a locked school it can help renew, with billing starters', () => {
    const r = smallTalkReply('greeting', ctx({ locked: true }));
    expect(r.text).toMatch(/locked/);
    expect(r.starters).toBe('billing');
  });
  it('thanks has no starters and no emoji', () => {
    const r = smallTalkReply('thanks', ctx());
    expect(r.starters).toBe(null);
    expect(r.text).not.toMatch(/\p{Extended_Pictographic}/u);
  });
  it('keeps every text short, true to the owner rules, and emoji only in a greeting', () => {
    for (const kind of ['greeting', 'about', 'thanks']) {
      for (const lang of ['en', 'sw']) {
        for (const locked of [false, true]) {
          const { text } = smallTalkReply(kind, ctx({ lang, locked, shipped: 'C' }));
          expect(words(text), `${kind} ${lang}`).toBeLessThanOrEqual(120);
          expect(text).not.toMatch(FORBIDDEN_TOPICS);
          if (kind !== 'greeting') expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
        }
      }
    }
  });
});
