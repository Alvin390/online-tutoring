// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readdirSync } from 'node:fs';
import { FeatureNote, WordsFile } from '../../../nova/brain/schema.js';
import { NOTE_IDS } from '../../../nova/brain/index.js';
import { loadNotes, loadWords, FEATURES_DIR } from '../../../nova/brain/load.node.js';

const notes = loadNotes();

describe('every Nova note has the agreed shape', () => {
  it('parses each note strictly (an unknown field fails)', () => {
    for (const n of notes) {
      const r = FeatureNote.safeParse(n);
      expect(r.success, `${n.id}: ${r.error?.issues?.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`).toBe(true);
    }
    expect(FeatureNote.safeParse({ ...notes[0], surprise: 1 }).success).toBe(false);
  });
  it('names each file after its id, with unique ids', () => {
    const files = readdirSync(FEATURES_DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
    expect(notes.map((n) => n.id).sort()).toEqual(files);
    expect(new Set(notes.map((n) => n.id)).size).toBe(notes.length);
  });
  it('lists every note file in index.js, and nothing else', () => {
    const files = readdirSync(FEATURES_DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
    expect([...NOTE_IDS].sort()).toEqual(files);
  });
  it('points related notes at notes that exist', () => {
    const ids = new Set(notes.map((n) => n.id));
    for (const n of notes) for (const r of n.related) expect(ids.has(r), `${n.id} → ${r}`).toBe(true);
  });
  it('has a valid words file', () => {
    expect(WordsFile.safeParse(loadWords()).success).toBe(true);
  });
});
