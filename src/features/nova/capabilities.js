/**
 * What Nova can do — the browser's copy of NOVA_CAPABILITIES in
 * api/_lib/nova/smallTalk.js (021Fixes / 05). The welcome reads this, so it
 * never promises tours before release B. tests/unit/nova/novaUi.test.jsx
 * fails if the two lists differ.
 */
const RELEASES = ['A', 'B', 'C'];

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
