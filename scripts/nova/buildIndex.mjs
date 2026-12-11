// Writes nova/brain/index.generated.json from the notes — 021Fixes / 01.
// Run after changing any note or words.json: `npm run nova:index`.
import { writeFileSync } from 'node:fs';
import { buildIndex } from '../../nova/brain/buildIndex.js';
import { loadNotes, loadWords, GENERATED_PATH } from '../../nova/brain/load.node.js';

const index = buildIndex(loadNotes(), loadWords());
const text = `${JSON.stringify(index)}\n`;
writeFileSync(GENERATED_PATH, text);
console.log(`nova index: ${index.ids.length} notes, ${Object.keys(index.terms).length} terms, ${Buffer.byteLength(text)} bytes`);
