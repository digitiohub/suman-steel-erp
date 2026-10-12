import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decrypt, encrypt, generateRecoveryCodes, normaliseRecoveryCode, parseEncryptionKey } from '../src/auth/crypto.js';
import { base32Decode, base32Encode, generateTotpSecret, otpauthUrl, timeStepOf, totpCode, verifyTotp } from '../src/auth/totp.js';

// RFC 6238, Appendix B: secret "12345678901234567890", HMAC-SHA1, last six digits.
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));
const RFC_VECTORS: [number, string][] = [
  [59, '287082'],
  [1111111109, '081804'],
  [1111111111, '050471'],
  [1234567890, '005924'],
  [2000000000, '279037'],
];

describe('2-step verification codes (TOTP, RFC 6238)', () => {
  it('2-step — codes match the RFC 6238 test vectors', () => {
    for (const [seconds, code] of RFC_VECTORS) {
      expect(totpCode(RFC_SECRET, timeStepOf(seconds * 1000))).toBe(code);
    }
  });

  it('2-step — the current window and one either side are accepted, two away is not', () => {
    const t = 1111111109 * 1000;
    expect(verifyTotp(RFC_SECRET, '081804', t)).toBe(timeStepOf(t));
    expect(verifyTotp(RFC_SECRET, '081804', t + 30_000)).toBe(timeStepOf(t));
    expect(verifyTotp(RFC_SECRET, '081804', t - 30_000)).toBe(timeStepOf(t));
    expect(verifyTotp(RFC_SECRET, '081804', t + 60_000)).toBeNull();
    expect(verifyTotp(RFC_SECRET, '081 804', t)).toBe(timeStepOf(t)); // spaces are fine
    expect(verifyTotp(RFC_SECRET, '08180', t)).toBeNull();
    expect(verifyTotp(RFC_SECRET, 'abcdef', t)).toBeNull();
  });

  it('2-step — base32 round-trips and a new secret is 160 bits', () => {
    const bytes = randomBytes(20);
    expect(base32Decode(base32Encode(bytes)).equals(bytes)).toBe(true);
    expect(base32Decode(generateTotpSecret()).length).toBe(20);
    expect(generateTotpSecret()).not.toBe(generateTotpSecret());
  });

  it('2-step — the otpauth link names the ERP and the user for the authenticator app', () => {
    const url = otpauthUrl('SUMAN ERP', 'rajesh@example.test', 'ABCDEFGH');
    expect(url).toBe('otpauth://totp/SUMAN%20ERP%3Arajesh%40example.test?secret=ABCDEFGH&issuer=SUMAN%20ERP&algorithm=SHA1&digits=6&period=30');
  });
});

describe('Encrypted 2-step secret', () => {
  const key = randomBytes(32);

  it('2-step — the secret is stored encrypted and comes back intact', () => {
    const sealed = encrypt('JBSWY3DPEHPK3PXP', key);
    expect(sealed).not.toContain('JBSWY3DP');
    expect(decrypt(sealed, key)).toBe('JBSWY3DPEHPK3PXP');
  });

  it('2-step — a tampered or foreign-key ciphertext is refused', () => {
    const sealed = encrypt('JBSWY3DPEHPK3PXP', key);
    const buf = Buffer.from(sealed, 'base64');
    buf[buf.length - 1] = (buf[buf.length - 1] ?? 0) ^ 0x01;
    expect(() => decrypt(buf.toString('base64'), key)).toThrow();
    expect(() => decrypt(sealed, randomBytes(32))).toThrow();
  });

  it('2-step — APP_ENCRYPTION_KEY must be 32 bytes of base64, with a clear message otherwise', () => {
    expect(parseEncryptionKey(key.toString('base64')).equals(key)).toBe(true);
    expect(() => parseEncryptionKey(undefined)).toThrow(/APP_ENCRYPTION_KEY must be 32 random bytes/);
    expect(() => parseEncryptionKey('too-short')).toThrow(/APP_ENCRYPTION_KEY/);
  });
});

describe('Recovery codes', () => {
  it('Recovery codes — ten distinct codes, easy to read, compared without dashes or case', () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) expect(c).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    expect(normaliseRecoveryCode(' k7mp-3qrt 9xwa ')).toBe('K7MP3QRT9XWA');
  });
});
