// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildIndex } from '../../../nova/brain/buildIndex.js';
import { loadNotes, loadWords, GENERATED_PATH } from '../../../nova/brain/load.node.js';

describe('the prebuilt index the Worker loads', () => {
  const onDisk = readFileSync(GENERATED_PATH, 'utf8');
  it('matches a fresh build of the notes (run `npm run nova:index` if this fails)', () => {
    expect(JSON.parse(onDisk)).toEqual(buildIndex(loadNotes(), loadWords()));
  });
  it('keeps each alias of two or more words as a phrase, in index words', () => {
    const notes = [{ id: 'x', title: 'X', summary: 's', aliases: ['block those who have not paid', 'columns'], keywords: [], faqs: [], uiLabels: [] }];
    const words = { synonyms: { pay: ['paid'] }, swahili: {}, stop: ['those', 'who', 'have', 'not'] };
    expect(buildIndex(notes, words).phrases).toEqual([[0, ['block', 'unpaid']]]);
  });
  // 021Fixes / 04: the meaning fallback embeds exactly the text phase 00
  // measured (title. summary. aliases. faq questions), built here, never in
  // the Worker; the hash keys the Worker's vector cache.
  it('carries each note’s meaning text and one content hash', () => {
    const note = { id: 'x', title: 'Blocking', summary: 'A blocked student cannot join.', aliases: ['kick out', 'ban'], keywords: ['k'], faqs: [{ q: 'Can I undo?', a: 'Yes.' }], uiLabels: [] };
    const words = { synonyms: {}, swahili: {}, stop: [] };
    const a = buildIndex([note], words);
    expect(a.embed.texts).toEqual(['Blocking. A blocked student cannot join.. kick out. ban. Can I undo?']);
    expect(a.embed.hash).toMatch(/^[0-9a-f]{8}$/);
    expect(buildIndex([note], words).embed.hash).toBe(a.embed.hash);
    expect(buildIndex([{ ...note, summary: 'Changed.' }], words).embed.hash).not.toBe(a.embed.hash);
  });
  it('stays within 150 KB, so the cold start stays far inside the CPU limit', () => {
    expect(Buffer.byteLength(onDisk)).toBeLessThanOrEqual(150 * 1024);
  });
});
