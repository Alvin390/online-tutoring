// 016Fixes / 11, 13, 14 — tells the console that a workflow stopped before its
// own steps ran (install or build), so the job shows Failed with Retry instead
// of running for ever.   JOB_ID=… WHAT="the build" node reportFailure.mjs
import { consoleApi } from './lib/consoleApi.mjs';

if (process.env.DRY_RUN === 'true') process.exit(0);
const api = consoleApi({ url: process.env.CONSOLE_URL, secret: process.env.PROVISION_SECRET });
await api.report(process.env.JOB_ID ?? '', 'start', 'failed', { detail: 'The GitHub run stopped before its steps (install or build). See the run on GitHub.' });
console.log('reported');
