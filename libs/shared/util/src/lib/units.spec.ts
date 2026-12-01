import { describe, expect, it } from 'vitest';
import { formatLength, inchesToMm, metresToMm, mmToInches, parseLength } from './units';

describe('units', () => {
  describe('conversions', () => {
    it('round-trips metres and millimetres at storage precision', () => {
      expect(metresToMm(3.62)).toBe(3620);
      expect(metresToMm(0.0004)).toBe(0);
    });

    it('converts inches exactly (25.4 mm per inch)', () => {
      expect(inchesToMm(1)).toBe(25);
      expect(inchesToMm(12)).toBe(305);
      expect(mmToInches(254)).toBeCloseTo(10, 10);
    });
  });

  describe('formatLength', () => {
    it.each([
      [3620, '3.62 m'],
      [1000, '1.00 m'],
      [850, '850 mm'],
      [0, '0 mm'],
      [-1200, '−1.20 m'],
    ])('metric %i mm → %s', (mm, expected) => {
      expect(formatLength(mm, 'metric')).toBe(expected);
    });

    it.each([
      [3620, '11′ 10½″'],
      [305, '1′ 0″'],
      [83, '0′ 3¼″'],
      [2438, '8′ 0″'], // 95.98″ rounds up to a whole 8 feet
      [2420, '7′ 11¼″'],
    ])('imperial %i mm → %s', (mm, expected) => {
      expect(formatLength(mm, 'imperial')).toBe(expected);
    });

    it('rejects non-finite input', () => {
      expect(() => formatLength(Number.NaN, 'metric')).toThrow(RangeError);
    });
  });

  describe('parseLength', () => {
    it.each([
      ['3.62', 3620],
      ['3,62 m', 3620],
      ['3620', 3620],
      ['3620mm', 3620],
      ['362 cm', 3620],
      [' 2.7m ', 2700],
    ])('metric %j → %i mm', (input, expected) => {
      expect(parseLength(input, 'metric')).toBe(expected);
    });

    it.each([
      [`11' 10"`, 3607],
      ['11ft 10in', 3607],
      ['142"', 3607],
      [`11' 10 1/2"`, 3620],
      ['11′', 3353],
      ['1/2"', 13],
    ])('imperial %j → %i mm', (input, expected) => {
      expect(parseLength(input, 'imperial')).toBe(expected);
    });

    it.each(['', 'abc', '-3', '0', '3.6.2', `1/0"`, '1'.repeat(40)])('rejects %j', (input) => {
      expect(parseLength(input, 'metric')).toBeNull();
      expect(parseLength(input, 'imperial')).toBeNull();
    });
  });
});
