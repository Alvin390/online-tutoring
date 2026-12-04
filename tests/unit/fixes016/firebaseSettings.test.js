import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * 016Fixes / 01 — one build for every school: Firebase starts with the
 * school's settings from the bootstrap; the build-time (pilot) values are a
 * fallback ONLY on the pilot's own addresses, so a new school's staff can
 * never be signed in to the pilot's project.
 */

const SCHOOL_B = {
  apiKey: 'AIza-school-b', authDomain: 'ot-school-b.firebaseapp.com', projectId: 'ot-school-b',
  appId: '1:9:web:b', messagingSenderId: '9', storageBucket: 'ot-school-b.firebasestorage.app',
};

const bootstrap = vi.fn();
vi.mock('@services/api/public', () => ({ getPublicBootstrap: (...a) => bootstrap(...a) }));
const initializeApp = vi.fn((cfg) => ({ name: '[DEFAULT]', options: cfg }));
vi.mock('firebase/app', () => ({ initializeApp: (...a) => initializeApp(...a), getApps: () => [] }));

let settings;
beforeEach(async () => {
  vi.resetModules();
  bootstrap.mockReset();
  initializeApp.mockClear();
  settings = await import('@services/firebase/settings');
  settings.__resetFirebaseSettings();
});

describe('which settings Firebase starts with', () => {
  it('the bootstrap\'s settings, on any address', async () => {
    bootstrap.mockResolvedValue({ firebase: SCHOOL_B });
    await settings.loadFirebaseSettings();
    expect(settings.firebaseSettings('school-b.alvinkariuki07.workers.dev')).toEqual(SCHOOL_B);
    expect(settings.firebaseSettings('online-tutoring.alvinkariuki07.workers.dev')).toEqual(SCHOOL_B);
  });

  it('extra fields from the bootstrap are dropped', async () => {
    bootstrap.mockResolvedValue({ firebase: { ...SCHOOL_B, private_key: 'x' } });
    await settings.loadFirebaseSettings();
    expect(settings.firebaseSettings('school-b.alvinkariuki07.workers.dev')).not.toHaveProperty('private_key');
  });

  it('no settings: the pilot falls back to its build values; its previews and this machine too', async () => {
    bootstrap.mockResolvedValue({ firebase: null });
    await settings.loadFirebaseSettings();
    for (const host of ['online-tutoring.alvinkariuki07.workers.dev', '0d3dc168-online-tutoring.alvinkariuki07.workers.dev', '016-fixes-online-tutoring.alvinkariuki07.workers.dev', 'localhost', '127.0.0.1']) {
      expect(() => settings.firebaseSettings(host), host).not.toThrow();
    }
  });

  it('no settings on another school\'s address: fails closed (never the pilot\'s project)', async () => {
    bootstrap.mockResolvedValue({ firebase: null });
    await settings.loadFirebaseSettings();
    expect(() => settings.firebaseSettings('school-b.alvinkariuki07.workers.dev')).toThrow(settings.FirebaseSettingsMissing);
    expect(() => settings.firebaseSettings('online-tutoring.evil.example')).toThrow(settings.FirebaseSettingsMissing);
  });

  it('a half config is ignored (no mix of two projects)', async () => {
    bootstrap.mockResolvedValue({ firebase: { apiKey: 'AIza-b', projectId: 'ot-school-b' } });
    await settings.loadFirebaseSettings();
    expect(() => settings.firebaseSettings('school-b.alvinkariuki07.workers.dev')).toThrow(settings.FirebaseSettingsMissing);
  });

  it('the bootstrap failing does not throw (the address decides)', async () => {
    bootstrap.mockRejectedValue(new Error('offline'));
    await expect(settings.loadFirebaseSettings()).resolves.toBeUndefined();
  });

  it('the Firebase app is created with the school\'s settings', async () => {
    bootstrap.mockResolvedValue({ firebase: SCHOOL_B });
    await settings.loadFirebaseSettings();
    await import('@services/firebase/app');
    expect(initializeApp).toHaveBeenCalledWith(SCHOOL_B);
  });
});

describe('the saved copy (offline) keeps the settings', () => {
  it('a staff page offline still finds its own school', async () => {
    vi.doUnmock('@services/api/public');
    vi.resetModules();
    const client = await import('@services/api/client');
    const spy = vi.spyOn(client, 'apiGet');
    const pub = await import('@services/api/public');
    pub.__resetPublicBootstrap();
    spy.mockResolvedValueOnce({ flags: {}, sessions: [], firebase: SCHOOL_B });
    await pub.getPublicBootstrap({ force: true });
    spy.mockRejectedValueOnce(new Error('offline'));
    const copy = await pub.getPublicBootstrap({ force: true });
    expect(copy.fromCache).toBe(true);
    expect(copy.firebase).toEqual(SCHOOL_B);
  });
});
