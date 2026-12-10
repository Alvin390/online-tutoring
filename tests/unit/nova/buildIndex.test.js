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
  it('stays within 150 KB, so the cold start stays far inside the CPU limit', () => {
    expect(Buffer.byteLength(onDisk)).toBeLessThanOrEqual(150 * 1024);
  });
});
