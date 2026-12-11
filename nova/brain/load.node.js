/**
 * Reads the notes from disk — for the index build and the tests only (Node).
 * The Worker loads the prebuilt index.generated.json instead.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NOTE_IDS } from './index.js';

export const FEATURES_DIR = fileURLToPath(new URL('./features/', import.meta.url));
export const GENERATED_PATH = fileURLToPath(new URL('./index.generated.json', import.meta.url));

export const loadNotes = () => NOTE_IDS.map((id) => JSON.parse(readFileSync(new URL(`./features/${id}.json`, import.meta.url), 'utf8')));
export const loadWords = () => JSON.parse(readFileSync(new URL('./words.json', import.meta.url), 'utf8'));
