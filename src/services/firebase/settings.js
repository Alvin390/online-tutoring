import { getPublicBootstrap } from '@services/api/public';

/**
 * The Firebase web settings this page uses — 016Fixes / 01 (one build for
 * every school).
 *
 * Each school's Worker serves its own settings in the public bootstrap
 * (`firebase`), so one build signs every school's staff in to THAT school's
 * project. The staff shell (and analytics) wait for them before Firebase
 * starts (loadFirebaseSettings); nothing else imports Firebase.
 *
 * The build-time values (VITE_FIREBASE_*) are the PILOT's project. They are a
 * fallback ONLY on the pilot's own addresses (its address, its preview
 * versions, and this machine): anywhere else a missing setting fails closed,
 * so a new school's staff can never be signed in to the pilot's data.
 * REMOVE the fallback once the pilot serves its settings (016Fixes / 13).
 */

const BUILD = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID,
};
const REQUIRED = ['apiKey', 'authDomain', 'projectId', 'appId'];
const FIELDS = ['apiKey', 'authDomain', 'projectId', 'appId', 'messagingSenderId', 'storageBucket', 'measurementId'];

const PILOT_HOST = 'online-tutoring.alvinkariuki07.workers.dev';
/** The pilot's address, its preview versions/branches, or this machine. */
export function isPilotHost(host) {
  return host === PILOT_HOST
    || /^[a-z0-9-]+-online-tutoring\.alvinkariuki07\.workers\.dev$/.test(host ?? '')
    || host === 'localhost' || host === '127.0.0.1';
}

let runtime = null;

/** Keeps a complete settings object from the bootstrap; ignores anything else. */
export function setFirebaseSettings(settings) {
  if (!settings || typeof settings !== 'object') return false;
  if (!REQUIRED.every((key) => typeof settings[key] === 'string' && settings[key])) return false;
  runtime = Object.fromEntries(FIELDS.filter((key) => typeof settings[key] === 'string' && settings[key]).map((key) => [key, settings[key]]));
  return true;
}

export class FirebaseSettingsMissing extends Error {
  constructor() {
    super("This school's sign-in settings could not be loaded. Check your connection, then reload the page.");
    this.name = 'FirebaseSettingsMissing';
  }
}

/** The settings to start Firebase with (throws on a non-pilot address without them). */
export function firebaseSettings(host = typeof window !== 'undefined' ? window.location.hostname : '') {
  if (runtime) return runtime;
  if (isPilotHost(host)) return BUILD;
  throw new FirebaseSettingsMissing();
}

/** Waits for the bootstrap (already fetched by the page: no new request) and keeps its settings. */
export async function loadFirebaseSettings() {
  try {
    const boot = await getPublicBootstrap();
    setFirebaseSettings(boot?.firebase);
  } catch {
    // No bootstrap and no saved copy: firebaseSettings() decides (pilot
    // fallback, or the error screen).
  }
}

/** For tests. */
export function __resetFirebaseSettings() {
  runtime = null;
}
