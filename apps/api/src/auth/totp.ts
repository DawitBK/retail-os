import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

/**
 * One-time codes as every authenticator app makes them (RFC 6238: SHA-1, six digits, a new one every
 * 30 seconds), and the two things around them: keeping the shared secret, and recovery codes for the
 * day the phone is gone. Only Node's own crypto is used.
 */

const STEP_SECONDS = 30;
const DIGITS = 6;
/** A phone's clock may be this many steps off, either way. */
const DRIFT = 1;

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** RFC 4648 base32 without padding: how apps want the secret typed, and easy to read aloud. */
export function base32(bytes: Uint8Array): string {
  let bits = '';
  for (const byte of bytes) bits += byte.toString(2).padStart(8, '0');
  return (bits.match(/.{1,5}/g) ?? [])
    .map((five) => ALPHABET[parseInt(five.padEnd(5, '0'), 2)])
    .join('');
}

export const newSecret = (): Buffer => randomBytes(20);

/** RFC 4226: the code for one step. */
export function codeFor(secret: Uint8Array, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', secret).update(counter).digest();
  const at = mac[mac.length - 1]! & 0x0f;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 10 ** DIGITS).padStart(DIGITS, '0');
}

export const stepAt = (at: Date): number => Math.floor(at.getTime() / 1000 / STEP_SECONDS);

/**
 * The step a code belongs to, or null when it is not right. Only steps after `lastStep` count, so a code
 * that was used, or one older than it, is never good again.
 */
export function matchStep(
  secret: Uint8Array,
  code: string,
  at: Date,
  lastStep: number,
): number | null {
  const given = Buffer.from(code);
  let found: number | null = null;
  for (let step = stepAt(at) - DRIFT; step <= stepAt(at) + DRIFT; step += 1) {
    const expected = Buffer.from(codeFor(secret, step));
    const same = given.length === expected.length && timingSafeEqual(given, expected);
    if (same && step > lastStep) found ??= step;
  }
  return found;
}

/** What the QR code says to an authenticator app. */
export function enrolmentUri(secret: Uint8Array, email: string): string {
  const issuer = encodeURIComponent('Retail OS');
  return `otpauth://totp/${issuer}:${encodeURIComponent(email)}?secret=${base32(secret)}&issuer=${issuer}`;
}

/**
 * The secret has to be readable to check a code, so unlike a password it cannot be stored as a hash. It is
 * encrypted (AES-256-GCM) with a key made from the server's own, so a copy of the database, a backup for
 * example, is not enough to make codes. The user's id is bound in: a secret moved to another row does not open.
 */
const keyFrom = (serverKey: string) =>
  Buffer.from(hkdfSync('sha256', serverKey, '', 'retail-os second factor', 32));

export function seal(secret: Uint8Array, serverKey: string, userId: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFrom(serverKey), iv).setAAD(Buffer.from(userId));
  const body = Buffer.concat([cipher.update(secret), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}

/** Throws when the server's key is not the one it was sealed with. */
export function unseal(sealed: string, serverKey: string, userId: string): Buffer {
  const raw = Buffer.from(sealed, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', keyFrom(serverKey), raw.subarray(0, 12), {
    authTagLength: 16,
  })
    .setAAD(Buffer.from(userId))
    .setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
}

const RECOVERY_CODES = 8;

/** 120 random bits each, in groups that can be copied from paper. Too many to guess, so a plain hash keeps them. */
export const newRecoveryCodes = (): string[] =>
  Array.from({ length: RECOVERY_CODES }, () => base32(randomBytes(15)).match(/.{4}/g)!.join('-'));

/** A code as typed: spaces, dashes and small letters do not matter. */
export const normaliseCode = (typed: string): string => typed.replace(/[\s-]/g, '').toUpperCase();

export const recoveryHash = (code: string): string =>
  createHash('sha256').update(normaliseCode(code)).digest('hex');
