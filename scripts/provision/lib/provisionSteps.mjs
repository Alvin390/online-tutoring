import { randomBytes } from 'node:crypto';
import { signRequest } from './sign.mjs';

/**
 * A new school, step by step — 016Fixes / 11 (recipe: feasibility.md).
 * Every step either sees its work already done (skipped on a re-run) or does
 * it. Nothing here prints a secret; reports carry ids and plain words.
 *
 * ctx: { job, google: { g, poll }, cf, sharedEnv, billingAccount, location,
 *        firebaseDeploy(projectId), writeSecretsFile(obj) → path,
 *        removeFile(path), configPath, fetchImpl, sleep, now }
 */

const CRM = 'https://cloudresourcemanager.googleapis.com/v3';
const FB = 'https://firebase.googleapis.com/v1beta1';
const SU = 'https://serviceusage.googleapis.com/v1';
const FS = 'https://firestore.googleapis.com/v1';

export const APIS = ['firestore.googleapis.com', 'identitytoolkit.googleapis.com', 'iam.googleapis.com', 'firebaserules.googleapis.com',
  'firebasestorage.googleapis.com', 'storage.googleapis.com', 'serviceusage.googleapis.com', 'cloudresourcemanager.googleapis.com',
  'billingbudgets.googleapis.com'];

/** The shared values every school gets (anything else in SCHOOL_SHARED_ENV is ignored). */
export const SHARED_NAMES = Object.freeze([
  'PAYSTACK_SECRET_KEY_LIVE', 'PAYSTACK_SECRET_KEY_TEST',
  'PAYSTACK_PLAN_BRONZE_LIVE', 'PAYSTACK_PLAN_SILVER_LIVE', 'PAYSTACK_PLAN_GOLD_LIVE',
  'PAYSTACK_PLAN_BRONZE_TEST', 'PAYSTACK_PLAN_SILVER_TEST', 'PAYSTACK_PLAN_GOLD_TEST',
  'DARAJA_SANDBOX_CONSUMER_KEY', 'DARAJA_SANDBOX_CONSUMER_SECRET', 'DARAJA_SANDBOX_PASSKEY', 'DARAJA_SANDBOX_SHORTCODE', 'DARAJA_SANDBOX_SHORTCODE_TYPE',
  'HASHBACK_API_KEY', 'GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET', 'GMAIL_REFRESH_TOKEN', 'GMAIL_SENDER', 'REPORT_RECIPIENT',
]);

/** Made for this school alone. */
export const OWN_NAMES = Object.freeze([
  'FIREBASE_SERVICE_ACCOUNT', 'FIREBASE_STORAGE_BUCKET', 'APP_ENCRYPTION_KEY', 'CRON_SECRET', 'CONSOLE_SECRET', 'PUBLIC_BASE_URL',
  'FIREBASE_WEB_API_KEY', 'FIREBASE_WEB_AUTH_DOMAIN', 'FIREBASE_WEB_PROJECT_ID', 'FIREBASE_WEB_APP_ID',
  'FIREBASE_WEB_MESSAGING_SENDER_ID', 'FIREBASE_WEB_STORAGE_BUCKET',
]);

export function sharedSecrets(sharedEnv) {
  const out = {};
  for (const name of SHARED_NAMES) if (typeof sharedEnv?.[name] === 'string' && sharedEnv[name]) out[name] = sharedEnv[name];
  return out;
}

/** The school's own secrets that are still missing. `saKey` makes a new key only when the Worker has none. */
export async function ownSecrets(ctx, have) {
  const { job } = ctx;
  const web = ctx.webConfig ?? {};
  const s = {};
  const want = (name) => !have.includes(name);
  if (want('FIREBASE_SERVICE_ACCOUNT')) s.FIREBASE_SERVICE_ACCOUNT = await ctx.saKey();
  if (want('FIREBASE_STORAGE_BUCKET') && ctx.bucket) s.FIREBASE_STORAGE_BUCKET = ctx.bucket;
  if (want('APP_ENCRYPTION_KEY')) s.APP_ENCRYPTION_KEY = randomBytes(32).toString('base64');
  if (want('CRON_SECRET')) s.CRON_SECRET = randomBytes(32).toString('hex');
  if (want('CONSOLE_SECRET')) s.CONSOLE_SECRET = job.consoleSecret;
  if (want('PUBLIC_BASE_URL')) s.PUBLIC_BASE_URL = job.url;
  const webMap = {
    FIREBASE_WEB_API_KEY: web.apiKey, FIREBASE_WEB_AUTH_DOMAIN: web.authDomain, FIREBASE_WEB_PROJECT_ID: web.projectId,
    FIREBASE_WEB_APP_ID: web.appId, FIREBASE_WEB_MESSAGING_SENDER_ID: web.messagingSenderId,
    FIREBASE_WEB_STORAGE_BUCKET: web.storageBucket ?? ctx.bucket, FIREBASE_WEB_MEASUREMENT_ID: web.measurementId,
  };
  for (const [name, value] of Object.entries(webMap)) if (want(name) && value) s[name] = value;
  return s;
}

export function provisionSteps() {
  const id = (ctx) => ctx.job.projectId;
  const host = (ctx) => new URL(ctx.job.url).host;

  return [
    {
      name: 'project',
      describe: 'create the Google project',
      async done(ctx) {
        const p = await ctx.google.g('GET', `${CRM}/projects/${id(ctx)}`, undefined, { ok: [200, 403, 404] });
        if (p?.state === 'DELETE_REQUESTED') throw new Error(`the project id ${id(ctx)} is pending deletion; create the school with another address`);
        return p?.state === 'ACTIVE';
      },
      async run(ctx) {
        try {
          const op = await ctx.google.g('POST', `${CRM}/projects`, { projectId: id(ctx), displayName: `School ${ctx.job.slug}`.slice(0, 30) });
          await ctx.google.poll(CRM, op);
        } catch (err) {
          if (/quota|QUOTA|exceeded/i.test(err.message)) throw new Error('Google refused a new project: the project quota of the owner\'s account is used up. Ask Google for more (https://support.google.com/code/contact/project_quota_increase) or delete an old project.');
          throw err;
        }
        return { projectId: id(ctx) };
      },
    },
    {
      name: 'firebase',
      describe: 'add Firebase to it',
      async done(ctx) { return (await ctx.google.g('GET', `${FB}/projects/${id(ctx)}`, undefined, { ok: [200, 403, 404] }))?.projectId === id(ctx); },
      async run(ctx) {
        // No quota header: a brand-new project can't be the quota project yet (phase 00).
        const op = await ctx.google.g('POST', `${FB}/projects/${id(ctx)}:addFirebase`, {});
        await ctx.google.poll(FB, op);
      },
    },
    {
      name: 'billing',
      describe: 'link it to the owner\'s billing account (Blaze)',
      async done(ctx) {
        return (await ctx.google.g('GET', `https://cloudbilling.googleapis.com/v1/projects/${id(ctx)}/billingInfo`))?.billingEnabled === true;
      },
      async run(ctx) {
        if (!/^billingAccounts\/[A-Z0-9-]+$/.test(ctx.billingAccount ?? '')) throw new Error('no billing account configured (BILLING_ACCOUNT)');
        try {
          await ctx.google.g('PUT', `https://cloudbilling.googleapis.com/v1/projects/${id(ctx)}/billingInfo`, { billingAccountName: ctx.billingAccount });
        } catch (err) {
          if (/quota/i.test(err.message)) throw new Error('the billing account is at Google\'s project-link quota; raise it at https://support.google.com/code/contact/billing_quota_increase');
          throw err;
        }
      },
    },
    {
      name: 'apis',
      describe: 'turn on the Google services a school uses',
      async run(ctx) {
        const op = await ctx.google.g('POST', `${SU}/projects/${id(ctx)}/services:batchEnable`, { serviceIds: APIS }, { quota: id(ctx) });
        await ctx.google.poll(SU, op, { quota: id(ctx) });
      },
    },
    {
      name: 'firestore',
      describe: 'create the database (the pilot\'s region)',
      async done(ctx) { return Boolean((await ctx.google.g('GET', `${FS}/projects/${id(ctx)}/databases/(default)`, undefined, { quota: id(ctx), ok: [200, 404] }))?.locationId); },
      async run(ctx) {
        const op = await ctx.google.g('POST', `${FS}/projects/${id(ctx)}/databases?databaseId=(default)`, { locationId: ctx.location, type: 'FIRESTORE_NATIVE' }, { quota: id(ctx) });
        await ctx.google.poll(FS, op, { quota: id(ctx) });
      },
    },
    {
      name: 'auth',
      describe: 'turn on email and password sign-in for the school\'s address',
      async done(ctx) {
        const cfg = await ctx.google.g('GET', `https://identitytoolkit.googleapis.com/admin/v2/projects/${id(ctx)}/config`, undefined, { quota: id(ctx), ok: [200, 400, 404] });
        return cfg?.signIn?.email?.enabled === true && (cfg.authorizedDomains ?? []).includes(host(ctx));
      },
      async run(ctx) {
        const base = `https://identitytoolkit.googleapis.com/admin/v2/projects/${id(ctx)}`;
        let cfg = await ctx.google.g('GET', `${base}/config`, undefined, { quota: id(ctx), ok: [200, 400, 404] });
        if (cfg?.error || !cfg?.name) {
          await ctx.google.g('POST', `https://identitytoolkit.googleapis.com/v2/projects/${id(ctx)}/identityPlatform:initializeAuth`, {}, { quota: id(ctx) });
          cfg = await ctx.google.g('GET', `${base}/config`, undefined, { quota: id(ctx) });
        }
        const domains = [...new Set([...(cfg.authorizedDomains ?? []), host(ctx)])];
        await ctx.google.g('PATCH', `${base}/config?updateMask=signIn.email.enabled,signIn.email.passwordRequired,authorizedDomains`,
          { signIn: { email: { enabled: true, passwordRequired: true } }, authorizedDomains: domains }, { quota: id(ctx) });
      },
    },
    {
      name: 'webapp',
      describe: 'the web app and its sign-in settings',
      async run(ctx) {
        const list = await ctx.google.g('GET', `${FB}/projects/${id(ctx)}/webApps`, undefined, { quota: id(ctx) });
        let appId = (list.apps ?? []).find((a) => a.state !== 'DELETED')?.appId;
        if (!appId) {
          const op = await ctx.google.g('POST', `${FB}/projects/${id(ctx)}/webApps`, { displayName: 'school' }, { quota: id(ctx) });
          appId = (await ctx.google.poll(FB, op, { quota: id(ctx) })).appId;
        }
        ctx.webConfig = await ctx.google.g('GET', `${FB}/projects/${id(ctx)}/webApps/${appId}/config`, undefined, { quota: id(ctx) });
        if (ctx.webConfig?.projectId !== id(ctx) || !ctx.webConfig.apiKey) throw new Error('the web app settings came back incomplete');
        return { appId };
      },
    },
    {
      name: 'storage',
      describe: 'the file storage bucket',
      async done(ctx) {
        const b = await ctx.google.g('GET', `https://firebasestorage.googleapis.com/v1alpha/projects/${id(ctx)}/defaultBucket`, undefined, { quota: id(ctx), ok: [200, 403, 404] });
        const name = b?.bucket?.name?.split('/').pop();
        if (name) ctx.bucket = name;
        return Boolean(name);
      },
      async run(ctx) {
        const b = await ctx.google.g('POST', `https://firebasestorage.googleapis.com/v1alpha/projects/${id(ctx)}/defaultBucket`, { location: 'us-central1' }, { quota: id(ctx) });
        ctx.bucket = b?.bucket?.name?.split('/').pop() ?? `${id(ctx)}.firebasestorage.app`;
      },
    },
    {
      name: 'rules',
      describe: 'the database and storage rules and indexes (this build\'s)',
      async run(ctx) { await ctx.firebaseDeploy(id(ctx)); },
    },
    {
      name: 'budget',
      describe: 'a $1 budget alert for the project',
      async done(ctx) {
        if (!ctx.billingAccount) return false;
        const list = await ctx.google.g('GET', `https://billingbudgets.googleapis.com/v1/${ctx.billingAccount}/budgets`, undefined, { quota: id(ctx) });
        return (list.budgets ?? []).some((b) => b.displayName === `school ${id(ctx)}`);
      },
      async run(ctx) {
        const project = await ctx.google.g('GET', `${CRM}/projects/${id(ctx)}`);
        await ctx.google.g('POST', `https://billingbudgets.googleapis.com/v1/${ctx.billingAccount}/budgets`, {
          displayName: `school ${id(ctx)}`.slice(0, 60),
          budgetFilter: { projects: [project.name] },
          amount: { specifiedAmount: { currencyCode: ctx.budgetCurrency ?? 'USD', units: '1' } },
          thresholdRules: [{ thresholdPercent: 0.5 }, { thresholdPercent: 1.0 }],
        }, { quota: id(ctx) });
      },
    },
    {
      name: 'worker',
      describe: 'deploy the school\'s Worker (this build) with its secrets',
      async done(ctx) {
        const have = ctx.cf.secretNames(ctx.job.workerName);
        ctx.haveSecrets = have;
        if (!have) return false;
        const need = [...OWN_NAMES, ...Object.keys(sharedSecrets(ctx.sharedEnv))];
        return need.every((n) => have.includes(n));
      },
      async run(ctx) {
        const have = ctx.haveSecrets ?? ctx.cf.secretNames(ctx.job.workerName) ?? [];
        const secrets = { ...sharedSecrets(ctx.sharedEnv), ...(await ownSecrets(ctx, have)) };
        const file = ctx.writeSecretsFile(secrets);
        try {
          const versionId = ctx.cf.deploy(ctx.configPath, file);
          return { versionId };
        } finally {
          ctx.removeFile(file);
        }
      },
    },
    {
      name: 'health',
      describe: 'the school answers: health, its own sign-in settings, a signed status read',
      async run(ctx) {
        const f = ctx.fetchImpl ?? ((...a) => fetch(...a));
        const sleep = ctx.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
        const base = ctx.job.url;
        // Everything is tried again together: while a new address spreads
        // through Cloudflare, one call can land on the school and the next on
        // Cloudflare's placeholder page.
        const problem = async () => {
          try {
            const health = await f(`${base}/api/health`);
            if (health.status !== 200) return `the school's address answered ${health.status}`;
            const boot = await f(`${base}/api/public/bootstrap`).then((r) => r.json()).catch(() => null);
            if (!boot) return 'the new address is not answering steadily yet';
            if (boot.firebase?.projectId !== id(ctx)) return 'the school does not serve its own sign-in settings';
            const path = '/api/platform/status';
            const res = await f(`${base}${path}`, { headers: signRequest(ctx.job.consoleSecret, { method: 'GET', host: host(ctx), path }) });
            return res.status === 200 ? null : `a signed status read answered ${res.status}`;
          } catch { return 'the new address did not answer'; }
        };
        let why = 'not tried';
        for (let i = 0; i < (ctx.healthTries ?? 40) && why; i += 1) {
          if (i) await sleep(5000);
          why = await problem();
        }
        if (why) throw new Error(`${why} (after 3 minutes)`);
        return { healthy: true };
      },
    },
  ];
}
