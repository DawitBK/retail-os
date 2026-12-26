import { describe, expect, it } from 'vitest';
import {
  base32,
  codeFor,
  enrolmentUri,
  matchStep,
  newRecoveryCodes,
  newSecret,
  recoveryHash,
  seal,
  stepAt,
  unseal,
} from './totp.js';

// The key of the test vectors in RFC 4226 appendix D and RFC 6238 appendix B.
const RFC = Buffer.from('12345678901234567890');

describe('one-time codes', () => {
  it('are the ones in the RFCs', () => {
    expect(Array.from({ length: 10 }, (_, i) => codeFor(RFC, i))).toEqual([
      '755224',
      '287082',
      '359152',
      '969429',
      '338314',
      '254676',
      '287922',
      '162583',
      '399871',
      '520489',
    ]);
    const at = (seconds: number) => codeFor(RFC, stepAt(new Date(seconds * 1000)));
    expect([59, 1111111109, 1234567890, 20000000000].map(at)).toEqual([
      '287082',
      '081804',
      '005924',
      '353130',
    ]);
    expect(base32(RFC)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  });

  it('forgive a clock half a minute off, but not more', () => {
    const at = new Date(1_800_000_000_000);
    const now = stepAt(at);
    expect(matchStep(RFC, codeFor(RFC, now), at, 0)).toBe(now);
    expect(matchStep(RFC, codeFor(RFC, now - 1), at, 0)).toBe(now - 1);
    expect(matchStep(RFC, codeFor(RFC, now + 1), at, 0)).toBe(now + 1);
    expect(matchStep(RFC, codeFor(RFC, now - 2), at, 0)).toBeNull();
    expect(matchStep(RFC, codeFor(RFC, now + 2), at, 0)).toBeNull();
    expect(matchStep(RFC, '', at, 0)).toBeNull();
  });

  it('count once: the same one, or an older one, is refused after it', () => {
    const at = new Date(1_800_000_000_000);
    const now = stepAt(at);
    expect(matchStep(RFC, codeFor(RFC, now), at, now)).toBeNull();
    expect(matchStep(RFC, codeFor(RFC, now - 1), at, now)).toBeNull();
    expect(matchStep(RFC, codeFor(RFC, now + 1), at, now)).toBe(now + 1);
  });

  it('tell the app whose they are', () => {
    expect(enrolmentUri(RFC, 'a+b@shop.example')).toBe(
      'otpauth://totp/Retail%20OS:a%2Bb%40shop.example?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Retail%20OS',
    );
  });
});

describe('the stored secret', () => {
  const key = 'a server key of more than thirty-two characters';
  it('opens only with the same server key, for the same person', () => {
    const secret = newSecret();
    const sealed = seal(secret, key, 'person-1');
    expect(sealed).not.toContain(secret.toString('base64').slice(0, 10));
    expect(unseal(sealed, key, 'person-1').equals(secret)).toBe(true);
    expect(() => unseal(sealed, `${key}!`, 'person-1')).toThrow();
    expect(() => unseal(sealed, key, 'person-2')).toThrow();
  });
});

describe('recovery codes', () => {
  it('are eight different ones, and may be typed without the dashes', () => {
    const codes = newRecoveryCodes();
    expect(new Set(codes).size).toBe(8);
    for (const code of codes) expect(code).toMatch(/^([A-Z2-7]{4}-){5}[A-Z2-7]{4}$/);
    expect(recoveryHash(` ${codes[0]!.toLowerCase().replaceAll('-', ' ')}`)).toBe(
      recoveryHash(codes[0]!),
    );
  });
});
