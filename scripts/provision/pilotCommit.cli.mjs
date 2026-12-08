// Prints `commit=<sha>` (for $GITHUB_OUTPUT): the commit the pilot serves.
import { pilotCommit } from './lib/pilotCommit.mjs';
const { commit } = await pilotCommit();
if (!/^[0-9a-f]{7,40}$/.test(commit)) throw new Error('bad commit');
console.log(`commit=${commit}`);
