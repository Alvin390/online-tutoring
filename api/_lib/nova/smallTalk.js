/**
 * Greetings, "who are you / what can you do" and thanks — 021Fixes / 04
 * (owner 29, 2026-12-10). Never off-topic, never a gap: written replies with
 * no AI call and no neurons. Pure.
 *
 * What Nova says it can do comes from ONE list, filtered by what has shipped
 * and by the school's plan, so it never promises something the teacher can't
 * use. The chat window's first-open welcome reads the same list (phase 05).
 */
import { rawTokens } from '../../../nova/brain/text.js';
import { lowestPlanWith } from '../plans.js';

const RELEASES = ['A', 'B', 'C'];
const PLAN_NAMES = { bronze: 'Bronze', silver: 'Silver', gold: 'Gold' };

/**
 * `needs`: the plan feature the capability depends on (null: every plan).
 * `extra`: a sub-line that needs its own feature and switch (balances).
 */
export const NOVA_CAPABILITIES = Object.freeze([
  {
    id: 'explain', release: 'A', needs: 'nova',
    en: 'answer questions about any part of the app, step by step, in English or Swahili',
    sw: 'kujibu maswali kuhusu sehemu yoyote ya programu, hatua kwa hatua, kwa Kiingereza au Kiswahili',
  },
  {
    id: 'students', release: 'A', needs: 'nova',
    en: 'tell you how a student is doing{extra}, and count students, like who is waiting for approval',
    sw: 'kukuambia hali ya mwanafunzi{extra}, na kuhesabu wanafunzi, kama wanaosubiri kukubaliwa',
    extra: { needs: 'fees', flag: 'fees.enabled', en: ' and what they owe', sw: ' na salio lake la ada' },
  },
  {
    id: 'availability', release: 'A', needs: 'nova',
    en: "tell you when something isn't on your plan, is switched off or needs setting up",
    sw: 'kukuambia kitu kikiwa hakipo kwenye kifurushi chako, kimezimwa au kinahitaji kuwekwa',
  },
  {
    id: 'show', release: 'B', needs: 'novaShow',
    en: 'show you around your screen, button by button',
    sw: 'kukuonyesha skrini yako, kitufe kwa kitufe',
  },
  {
    id: 'do', release: 'C', needs: 'novaDo',
    en: 'do simple tasks like approving or blocking, after you confirm',
    sw: 'kufanya kazi rahisi kama kukubali au kuzuia, baada ya wewe kuthibitisha',
  },
]);

const shippedBy = (release, shipped) => RELEASES.indexOf(release) <= RELEASES.indexOf(shipped);
const has = (plan, feature) => plan?.features?.[feature] === true;

/** The capability lines this school can use now, in its language. */
export function capabilitiesFor({ plan, flags = {}, shipped = 'A', lang = 'en' }) {
  return NOVA_CAPABILITIES
    .filter((c) => shippedBy(c.release, shipped) && has(plan, c.needs))
    .map((c) => {
      const extra = c.extra && has(plan, c.extra.needs) && flags[c.extra.flag] === true ? c.extra[lang] : '';
      return c[lang].replace('{extra}', extra);
    });
}

/** One plain line about the cheapest plan with a shipped capability this school lacks, or ''. */
function planLine({ plan, shipped, lang }) {
  const missing = NOVA_CAPABILITIES.find((c) => shippedBy(c.release, shipped) && !has(plan, c.needs));
  if (!missing) return '';
  const name = PLAN_NAMES[lowestPlanWith(missing.needs)] ?? 'a higher plan';
  return lang === 'sw'
    ? ` Kwenye ${name} naweza pia ${missing.sw}.`
    : ` On ${name} I can also ${missing.en}.`;
}

// ---------------------------------------------------------------------------
// Recognising small talk. On raw tokens (lowercase, punctuation and emoji
// gone), so "Hello Nova!" and "hello nova" are the same.

const GREET_PHRASES = [
  /\bhow (are|r) (you|u)( doing| today)?\b/g,
  /\bhow is it going\b/g,
  /\bgood (morning|afternoon|evening|day)\b/g,
  /\bhabari (gani|yako|zako|za [a-z]+)\b/g,
  /\buko (aje|poa|sawa)\b/g,
];
const GREET_WORDS = new Set([
  'hi', 'hello', 'helo', 'hallo', 'hey', 'hiya', 'yo', 'morning', 'evening', 'afternoon',
  'habari', 'hujambo', 'jambo', 'mambo', 'sasa', 'niaje', 'vipi', 'poa', 'salaam', 'salam', 'salama', 'shikamoo', 'mzima',
  'nova', 'there', 'teacher', 'mwalimu', 'sir', 'madam', 'everyone', 'friend', 'rafiki', 'leo',
]);
const ABOUT = [
  /^(who|what) (are|r) (you|u)$/,
  /^(who|what) is nova$/,
  /^what (can|do) (you|u|nova) do( for me| here)?$/,
  /^how (can|do) (you|u|nova) help( me)?$/,
  /^what can i ask( you| nova)?$/,
  /^(are|r) (you|u) (a |an )?(robot|bot|ai|human|real person|person|machine)$/,
  /^help( me)?( please)?$/,
  /^(wewe|nova) ni (nani|nini)$/,
  /^unaweza (kufanya|kunisaidia) ?(nini|aje|vipi|na nini)?$/,
  /^unafanya nini$/,
];
const THANKS = /^((ok|okay|sawa|alright|great|nice|good) )?(thanks|thank (you|u)|thx|ty|asante|shukran|nashukuru)( (sana|so much|a lot|very much|nova|mwalimu))*$/;
const SWAHILI = new Set([
  'habari', 'hujambo', 'jambo', 'mambo', 'sasa', 'niaje', 'vipi', 'poa', 'salama', 'shikamoo', 'mzima', 'asubuhi', 'mchana', 'jioni',
  'mwalimu', 'za', 'uko', 'aje', 'gani', 'asante', 'shukran', 'nashukuru', 'sana', 'sawa', 'wewe', 'ni', 'nani', 'nini', 'unaweza',
  'kufanya', 'kunisaidia', 'unafanya', 'rafiki', 'leo',
]);

const clean = (text) => rawTokens(text).join(' ');

/** Leading greeting words and phrases removed: "hi nova what can you do" → "what can you do". */
export function withoutGreeting(text) {
  let t = clean(text);
  for (const re of GREET_PHRASES) t = t.replace(re, ' ');
  const tokens = t.split(' ').filter(Boolean);
  while (tokens.length && GREET_WORDS.has(tokens[0])) tokens.shift();
  return tokens.join(' ');
}

/** @returns {'greeting'|'about'|'thanks'|null} */
export function smallTalkKind(text) {
  const raw = clean(text);
  if (!raw) return null;
  const rest = withoutGreeting(text);
  if (!rest) return 'greeting';
  if (ABOUT.some((re) => re.test(rest))) return 'about';
  if (THANKS.test(rest)) return 'thanks';
  return null;
}

/** 'sw' when the small talk was in Swahili or Sheng. */
export function smallTalkLang(text) {
  const tokens = rawTokens(text);
  return tokens.some((t) => SWAHILI.has(t)) ? 'sw' : 'en';
}

// ---------------------------------------------------------------------------
// The replies.

const partOfDay = (hour) => (hour < 12 ? 0 : hour < 17 ? 1 : 2);
const HELLO = {
  en: ['Good morning!', 'Good afternoon!', 'Good evening!'],
  sw: ['Habari za asubuhi!', 'Habari za mchana!', 'Habari za jioni!'],
};
const LOCKED = {
  en: ' Your account is locked right now. I can help you renew it.',
  sw: ' Akaunti yako imefungwa kwa sasa. Naweza kukusaidia kuilipia upya.',
};

/**
 * @returns {{ type: 'greeting'|'about'|'thanks', text: string, starters: 'tab'|'billing'|null }}
 * `starters`: which starter questions the chat window shows as chips.
 */
export function smallTalkReply(kind, { plan, flags = {}, lang = 'en', nairobiHour = 12, locked = false, shipped = 'A' }) {
  const l = lang === 'sw' ? 'sw' : 'en';
  const starters = locked ? 'billing' : 'tab';
  if (kind === 'thanks') {
    return {
      type: 'thanks',
      text: l === 'sw' ? 'Karibu sana! Niko hapa wakati wowote ukinihitaji.' : "You're welcome! I'm here whenever you need me.",
      starters: null,
    };
  }
  if (kind === 'greeting') {
    const hello = HELLO[l][partOfDay(nairobiHour)];
    const body = l === 'sw'
      ? ' 👋 Mimi ni Nova, msaidizi wako hapa kwenye dashibodi. Niulize chochote kuhusu kuitumia, kama kukubali wanafunzi wapya, kuzuia au kufungua mwanafunzi, au kuweka link ya darasa, nami nitakuelekeza hatua kwa hatua. Pia naweza kukuambia hali ya mwanafunzi yeyote: uliza tu "Brian amezuiwa?" Ungependa tufanye nini leo?'
      : " 👋 I'm Nova, your helper here in the dashboard. Ask me anything about using it, like approving new students, blocking or unblocking someone, or setting your class link, and I'll walk you through it step by step. I can also tell you how any student is doing: just ask \"Is Brian blocked?\" What would you like to do today?";
    return { type: 'greeting', text: locked ? `${hello} 👋 ${l === 'sw' ? 'Mimi ni Nova.' : "I'm Nova."}${LOCKED[l]}` : hello + body, starters };
  }
  // about. Locked: only renewing helps, so say that and nothing else.
  if (locked) {
    return {
      type: 'about',
      text: l === 'sw'
        ? 'Mimi ni Nova, msaidizi aliyejengwa ndani ya dashibodi yako. Akaunti yako imefungwa kwa sasa. Naweza kukusaidia kuilipia upya, na ikishalipiwa nitakusaidia na mengine yote tena.'
        : "I'm Nova, the assistant built into your dashboard. Your account is locked right now. I can help you renew it, and once it's renewed I can help with everything else again.",
      starters,
    };
  }
  const caps = capabilitiesFor({ plan, flags, shipped, lang: l }).map((c, i) => `${i + 1}. ${c[0].toUpperCase()}${c.slice(1)}.`);
  const text = l === 'sw'
    ? `Mimi ni Nova, msaidizi aliyejengwa ndani ya dashibodi yako. Naweza:\n${caps.join('\n')}\n${planLine({ plan, shipped, lang: l }).trim()}${planLine({ plan, shipped, lang: l }) ? '\n' : ''}Najua programu hii tu, kwa hivyo siwezi kusaidia na kazi za shule au maswali ya jumla. Mimi ni AI na naweza kukosea, kwa hivyo hakikisha jambo lolote muhimu.${' Ungependa kujaribu nini?'}`
    : `I'm Nova, the assistant built into your dashboard. Here's how I can help:\n${caps.join('\n')}\n${planLine({ plan, shipped, lang: l }).trim()}${planLine({ plan, shipped, lang: l }) ? '\n' : ''}I only know this app, so I can't help with homework or general questions. I'm an AI and can make mistakes, so check anything important.${' What would you like to try?'}`;
  return { type: 'about', text, starters };
}
