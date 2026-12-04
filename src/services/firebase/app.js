import { initializeApp, getApps } from 'firebase/app';
import { firebaseSettings } from './settings';

/**
 * The Firebase app alone — Phase 13 / 08 A2. Split from config.js so that
 * analytics (loaded on demand, possibly on a public page) can get the app
 * without also initialising Auth and Firestore.
 */
// 016Fixes / 01: the school's settings from the bootstrap (one build for
// every school); see ./settings.js for the pilot-only build-time fallback.
const app = getApps()[0] ?? initializeApp(firebaseSettings());

export default app;
