import { editableLength, formatArea, formatLength, parseLength } from './units';

describe('lengths', () => {
  it.each([
    ['3.6', 'metric', 3600],
    ['3,6 m', 'metric', 3600],
    ['3600mm', 'metric', 3600],
    ['360 cm', 'metric', 3600],
    ['  2.4555 ', 'metric', 2456],
    ['12', 'imperial', 3658],
    ['12\' 4"', 'imperial', 3759],
    ['12ft 4in', 'imperial', 3759],
    ['148 in', 'imperial', 3759],
    ['4"', 'metric', 102],
    ['3 m', 'imperial', 3000],
  ] as const)('parses %s (%s) as %i mm', (text, units, mm) => {
    expect(parseLength(text, units)).toBe(mm);
  });

  it.each(['', 'abc', '-3', '3 m 4', '1e9', '3..6', "'", 'x'.repeat(40)])('refuses %s', (text) => {
    expect(parseLength(text, 'metric')).toBeNull();
  });

  it('formats and round-trips', () => {
    expect(formatLength(3600, 'metric')).toBe('3.60 m');
    expect(formatLength(3605, 'metric')).toBe('3.605 m');
    expect(formatLength(3759, 'imperial')).toBe('12′ 4″');
    expect(formatLength(200, 'imperial')).toBe('8″');
    for (const mm of [100, 2456, 3600, 100000]) {
      expect(parseLength(editableLength(mm, 'metric'), 'metric')).toBe(mm);
      expect(
        Math.abs((parseLength(editableLength(mm, 'imperial'), 'imperial') ?? 0) - mm),
      ).toBeLessThanOrEqual(13);
    }
    expect(formatArea(12_000_000, 'metric')).toBe('12.0 m²');
    expect(formatArea(12_000_000, 'imperial')).toBe('129.2 sq ft');
  });
});
