import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Each school's CONSOLE_SECRET, kept in the console's KV ENCRYPTED —
 * 016Fixes / 06. AES-256-GCM under CONSOLE_KV_KEY (a console Worker secret:
 * 32 bytes, as 64 hex characters). Stored as "v1.<iv>.<ciphertext+tag>"
 * (base64url). A KV dump alone reveals no school secret; the page never
 * receives one.
 */

const VERSION = 'v1';

export class SecretBoxError extends Error {}

export function consoleKey(env) {
  const raw = String(env?.CONSOLE_KV_KEY ?? '');
  if (!/^[0-9a-f]{64}$/i.test(raw)) throw new SecretBoxError('CONSOLE_KV_KEY is not set (64 hex characters).');
  return Buffer.from(raw, 'hex');
}

export function sealSecret(env, plain) {
  if (typeof plain !== 'string' || plain.length < 16 || plain.length > 256) throw new SecretBoxError('A school secret is 16 to 256 characters.');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', consoleKey(env), iv);
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return `${VERSION}.${iv.toString('base64url')}.${body.toString('base64url')}`;
}

export function openSecret(env, sealed) {
  const [version, ivPart, bodyPart] = String(sealed ?? '').split('.');
  if (version !== VERSION || !ivPart || !bodyPart) throw new SecretBoxError('Not a sealed secret.');
  const iv = Buffer.from(ivPart, 'base64url');
  const body = Buffer.from(bodyPart, 'base64url');
  if (iv.length !== 12 || body.length < 17) throw new SecretBoxError('Not a sealed secret.');
  const decipher = createDecipheriv('aes-256-gcm', consoleKey(env), iv);
  decipher.setAuthTag(body.subarray(body.length - 16));
  return Buffer.concat([decipher.update(body.subarray(0, body.length - 16)), decipher.final()]).toString('utf8');
}
