import { randomUUID } from 'node:crypto';
import { sealSecret, openSecret } from './secretBox.js';

/**
 * The console's list of schools — 013Fixes / 38a; v2 in 016Fixes / 06 (owner
 * answer 7). Kept in the console's own KV (binding CONSOLE_KV, key
 * "registry"), edited in the console.
 *
 * Each school (v2):
 *   id, name                 the console's own name for it (console only)
 *   contact                  { person?, phone?, email?, location?, notes? }
 *   url                      the school's https origin (no path, no
 *                            credentials, not an IP or localhost)
 *   slug, workerName, firebaseProjectId   set by provisioning; entered ONCE
 *                            for a school made by hand (the pilot)
 *   createdAt                ms, or null for a v1 entry
 *   status                   provisioning | ready | suspended | failed | deleting
 *   secret                   that school's CONSOLE_SECRET, sealed with
 *                            CONSOLE_KV_KEY (./secretBox.js). Never sent to
 *                            the page: publicSchool() drops it.
 *   secretRef                v1: the NAME of a console secret to sign with
 *                            (kept until the school's secret is sealed here)
 *   binding                  optional NAME of a Service Binding
 *
 * A v1 entry ({ id, name, url, secretRef?, binding? }) is read as v2 and
 * saved as v2 at its first change. Nothing is lost.
 */

const KEY = 'registry';
export const MAX_SCHOOLS = 50;
export const STATUSES = Object.freeze(['provisioning', 'ready', 'suspended', 'failed', 'deleting']);
const SECRET_REF = /^CONSOLE_SECRET(_[A-Z0-9]{1,30})?$/;
const BINDING = /^[A-Z][A-Z0-9_]{2,40}$/;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const WORKER = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const PROJECT = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const PHONE = /^\+?[0-9][0-9 ()-]{5,18}[0-9]$/;
const CONTACT_LIMITS = { person: 80, phone: 20, email: 200, location: 120, notes: 1000 };

export class RegistryError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** The https origin of a school address, or a 400. */
export function schoolOrigin(raw) {
  let url;
  try { url = new URL(String(raw ?? '').trim()); } catch { throw new RegistryError(400, 'bad_url', 'Enter the school’s full https address.'); }
  const host = url.hostname.toLowerCase();
  const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':') || host.startsWith('[');
  if (url.protocol !== 'https:' || url.username || url.password || isIp || host === 'localhost' || !host.includes('.')
    || (url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) {
    throw new RegistryError(400, 'bad_url', 'Use the school’s https address only, like https://school.example.');
  }
  return url.origin;
}

/** Any stored entry (v1 or v2) as v2. */
export function asV2(s) {
  return {
    id: s.id,
    name: s.name,
    contact: s.contact && typeof s.contact === 'object' ? s.contact : {},
    url: s.url,
    slug: s.slug ?? null,
    workerName: s.workerName ?? null,
    firebaseProjectId: s.firebaseProjectId ?? null,
    createdAt: s.createdAt ?? null,
    status: STATUSES.includes(s.status) ? s.status : 'ready',
    ...(s.secret ? { secret: s.secret } : {}),
    ...(s.secretRef ? { secretRef: s.secretRef } : {}),
    ...(s.binding ? { binding: s.binding } : {}),
    v: 2,
  };
}

export const PILOT_HOST = 'online-tutoring.alvinkariuki07.workers.dev';

/** 016Fixes / 08: the pilot school (deleting it asks for an extra tick). */
export function isPilot(s) {
  let host = '';
  try { host = new URL(s.url).hostname; } catch { /* none */ }
  return s.workerName === 'online-tutoring' || host === PILOT_HOST;
}

/** What the page may see: never the sealed secret. */
export function publicSchool(s) {
  const { secret, ...rest } = asV2(s);
  return { ...rest, hasSecret: Boolean(secret), pilot: isPilot(s) };
}

/** Every school, v2, WITH its sealed secret (server side only). */
export async function readRegistry(kv) {
  const list = await kv.get(KEY, 'json');
  return Array.isArray(list) ? list.map(asV2) : [];
}

async function save(kv, list) {
  await kv.put(KEY, JSON.stringify(list.map(asV2)));
  return list;
}

function cleanName(name) {
  const n = String(name ?? '').trim().replace(/\s+/g, ' ');
  if (!n || n.length > 60) throw new RegistryError(400, 'bad_name', 'Give the school a name (up to 60 characters).');
  return n;
}

/** The contact details, checked: known fields only, each optional and capped. */
export function cleanContact(raw) {
  if (raw == null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new RegistryError(400, 'bad_contact', 'Contact details are a list of fields.');
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!(key in CONTACT_LIMITS)) throw new RegistryError(400, 'bad_contact', `Unknown contact field: ${key}.`);
    const v = String(value ?? '').trim();
    if (!v) continue;
    if (v.length > CONTACT_LIMITS[key]) throw new RegistryError(400, `bad_${key}`, `The ${key} is too long (up to ${CONTACT_LIMITS[key]} characters).`);
    if (key === 'email' && !EMAIL.test(v)) throw new RegistryError(400, 'bad_email', 'That email does not look right.');
    if (key === 'phone' && !PHONE.test(v)) throw new RegistryError(400, 'bad_phone', 'That phone number does not look right (digits, spaces, +, -).');
    out[key] = key === 'notes' ? v : v.replace(/\s+/g, ' ');
  }
  return out;
}

function checkOnce(field, value, pattern, message) {
  if (value == null || value === '') return null;
  const v = String(value).trim().toLowerCase();
  if (!pattern.test(v)) throw new RegistryError(400, `bad_${field}`, message);
  return v;
}

export async function addSchool(kv, body, env = {}) {
  const { name, url, secretRef, binding, contact, slug, workerName, firebaseProjectId, status, secret } = body ?? {};
  const origin = schoolOrigin(url);
  if (secretRef != null && secretRef !== '' && !SECRET_REF.test(secretRef)) {
    throw new RegistryError(400, 'bad_secret_ref', 'The secret is named like CONSOLE_SECRET or CONSOLE_SECRET_SCHOOL (the name, never the secret).');
  }
  if (binding != null && binding !== '' && !BINDING.test(binding)) throw new RegistryError(400, 'bad_binding', 'A binding name is capital letters, digits and _.');
  if (status != null && !STATUSES.includes(status)) throw new RegistryError(400, 'bad_status', 'Unknown status.');
  const list = await readRegistry(kv);
  if (list.some((s) => s.url === origin)) throw new RegistryError(409, 'duplicate', 'That school is already listed.');
  if (list.length >= MAX_SCHOOLS) throw new RegistryError(409, 'full', `Up to ${MAX_SCHOOLS} schools.`);
  const school = asV2({
    id: randomUUID().slice(0, 8),
    name: cleanName(name),
    contact: cleanContact(contact),
    url: origin,
    slug: checkOnce('slug', slug, SLUG, 'A slug is lowercase letters, digits and -.'),
    workerName: checkOnce('worker', workerName, WORKER, 'A Worker name is lowercase letters, digits and -.'),
    firebaseProjectId: checkOnce('project', firebaseProjectId, PROJECT, 'That is not a Google project id.'),
    createdAt: Date.now(),
    status: status ?? 'ready',
    ...(secret ? { secret: sealSecret(env, secret) } : {}),
    ...(secretRef ? { secretRef } : {}),
    ...(binding ? { binding } : {}),
  });
  await save(kv, [...list, school]);
  return list.concat(school);
}

/**
 * The console's own details: the name and contact (always), and the slug,
 * Worker and project id only while empty (entered once, for a school made by
 * hand). The address and the secret are never edited here. No call to the
 * school.
 */
export async function editSchool(kv, body) {
  const list = await readRegistry(kv);
  const i = list.findIndex((s) => s.id === String(body?.id ?? ''));
  if (i < 0) throw new RegistryError(404, 'not_found', 'That school is not listed.');
  const s = { ...list[i] };
  if (body.name !== undefined) s.name = cleanName(body.name);
  if (body.contact !== undefined) s.contact = cleanContact(body.contact);
  for (const [field, key, pattern, message] of [
    ['slug', 'slug', SLUG, 'A slug is lowercase letters, digits and -.'],
    ['workerName', 'worker', WORKER, 'A Worker name is lowercase letters, digits and -.'],
    ['firebaseProjectId', 'project', PROJECT, 'That is not a Google project id.'],
  ]) {
    if (body[field] === undefined || body[field] === '' || body[field] === null) continue;
    const v = checkOnce(key, body[field], pattern, message);
    if (s[field] && s[field] !== v) throw new RegistryError(409, `${key}_set`, `The ${field} is set once and cannot be changed here.`);
    s[field] = v;
  }
  list[i] = asV2(s);
  await save(kv, list);
  return list;
}

/** 016Fixes / 08: the status after a console action. */
export async function setStatus(kv, id, status) {
  if (!STATUSES.includes(status)) throw new RegistryError(400, 'bad_status', 'Unknown status.');
  const list = await readRegistry(kv);
  const i = list.findIndex((s) => s.id === id);
  if (i < 0) throw new RegistryError(404, 'not_found', 'That school is not listed.');
  list[i] = asV2({ ...list[i], status });
  await save(kv, list);
  return list[i];
}

/** Seals a school's secret into its entry (provisioning; the pilot's move). The reference is dropped. */
export async function setSecret(kv, env, id, plain) {
  const list = await readRegistry(kv);
  const i = list.findIndex((s) => s.id === id);
  if (i < 0) throw new RegistryError(404, 'not_found', 'That school is not listed.');
  const { secretRef: _dropped, ...rest } = list[i]; // eslint-disable-line no-unused-vars
  list[i] = asV2({ ...rest, secret: sealSecret(env, plain) });
  await save(kv, list);
  return publicSchool(list[i]);
}

/** The secret to sign this school's requests with: sealed here, else the named console secret. */
export function schoolSecret(school, env) {
  if (school.secret) return { secret: openSecret(env, school.secret), source: 'sealed' };
  const name = school.secretRef || 'CONSOLE_SECRET';
  return { secret: env?.[name] ?? null, source: name };
}

export async function removeSchool(kv, id) {
  const list = await readRegistry(kv);
  const next = list.filter((s) => s.id !== id);
  if (next.length === list.length) throw new RegistryError(404, 'not_found', 'That school is not listed.');
  return save(kv, next);
}
