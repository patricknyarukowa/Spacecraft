import { describe, expect, it } from 'vitest';
import { TEMPORARY_PASSWORD_ALPHABET, generateTemporaryPassword } from './temporary-password';

describe('generateTemporaryPassword', () => {
  it('produces five groups of four unambiguous symbols', () => {
    const password = generateTemporaryPassword();

    expect(password).toMatch(/^[A-Za-z0-9]{4}(-[A-Za-z0-9]{4}){4}$/);
    expect(
      password
        .replaceAll('-', '')
        .split('')
        .every((c) => TEMPORARY_PASSWORD_ALPHABET.includes(c)),
    ).toBe(true);
    expect(password).not.toMatch(/[0O1lI]/);
  });

  it('never repeats in practice', () => {
    const seen = new Set(Array.from({ length: 200 }, () => generateTemporaryPassword()));
    expect(seen.size).toBe(200);
  });

  it('discards bytes that would bias the distribution', () => {
    // 256 % 56 = 32, so bytes 224..255 must be skipped; feed only those first, then a valid byte.
    let calls = 0;
    const password = generateTemporaryPassword((buffer) => {
      buffer.fill(calls++ === 0 ? 255 : 0);
    });

    expect(calls).toBe(2);
    expect(password).toBe('aaaa-aaaa-aaaa-aaaa-aaaa');
  });
});
