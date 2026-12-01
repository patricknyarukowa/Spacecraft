/**
 * Length units. All geometry is stored as integer millimetres (ADR-018); these helpers convert for
 * display and parse what users type. Metric is the default; imperial is a display/input toggle only.
 */

export type UnitSystem = 'metric' | 'imperial';

export const MM_PER_INCH = 25.4;
export const INCHES_PER_FOOT = 12;

/** Rounds to the nearest whole millimetre (storage precision). */
export function roundMm(mm: number): number {
  return Math.round(mm);
}

export function mmToMetres(mm: number): number {
  return mm / 1000;
}

export function metresToMm(metres: number): number {
  return roundMm(metres * 1000);
}

export function mmToInches(mm: number): number {
  return mm / MM_PER_INCH;
}

export function inchesToMm(inches: number): number {
  return roundMm(inches * MM_PER_INCH);
}

export interface FormatLengthOptions {
  /** Metric: decimals for metres (default 2). */
  decimals?: number;
  /** Imperial: fraction denominator for inches (default 8, i.e. nearest 1/8"). */
  inchFraction?: 2 | 4 | 8 | 16;
}

/**
 * Formats a length for display.
 * - metric: `3.62 m`, or `850 mm` below one metre
 * - imperial: `11′ 10½″`, `0′ 3¼″`
 */
export function formatLength(mm: number, system: UnitSystem, options: FormatLengthOptions = {}): string {
  if (!Number.isFinite(mm)) {
    throw new RangeError('Length must be a finite number.');
  }

  const sign = mm < 0 ? '−' : '';
  const abs = Math.abs(mm);

  if (system === 'metric') {
    if (abs < 1000) {
      return `${sign}${Math.round(abs)} mm`;
    }
    return `${sign}${mmToMetres(abs).toFixed(options.decimals ?? 2)} m`;
  }

  const denominator = options.inchFraction ?? 8;
  const totalUnits = Math.round(mmToInches(abs) * denominator);
  const feet = Math.floor(totalUnits / (INCHES_PER_FOOT * denominator));
  const remainderUnits = totalUnits - feet * INCHES_PER_FOOT * denominator;
  const wholeInches = Math.floor(remainderUnits / denominator);
  const fractionUnits = remainderUnits % denominator;

  return `${sign}${feet}′ ${wholeInches}${formatFraction(fractionUnits, denominator)}″`;
}

const VULGAR: Record<string, string> = {
  '1/2': '½',
  '1/4': '¼',
  '3/4': '¾',
  '1/8': '⅛',
  '3/8': '⅜',
  '5/8': '⅝',
  '7/8': '⅞',
};

function formatFraction(numerator: number, denominator: number): string {
  if (numerator === 0) {
    return '';
  }
  const divisor = gcd(numerator, denominator);
  const key = `${numerator / divisor}/${denominator / divisor}`;
  return VULGAR[key] ?? ` ${key}`;
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

const METRIC_PATTERN = /^(?<value>\d+(?:[.,]\d+)?)\s*(?<unit>mm|cm|m)?$/i;
const IMPERIAL_PATTERN =
  /^(?:(?<feet>\d+(?:\.\d+)?)\s*(?:'|′|ft|feet|foot))?\s*(?:(?<inches>\d+(?:\.\d+)?)?\s*(?:(?<num>\d+)\/(?<den>\d+))?\s*(?:"|″|in|inch|inches)?)?$/i;

/**
 * Parses user input into millimetres, or returns `null` if it is not a valid positive length.
 * - metric: `3.62` (metres when no unit and value < 100, else millimetres), `3620mm`, `362 cm`, `3,62 m`
 * - imperial: `11' 10"`, `11ft 10in`, `142"`, `11' 10 1/2"`, `11'`
 */
export function parseLength(input: string, system: UnitSystem): number | null {
  const text = input.trim();
  if (text.length === 0 || text.length > 32) {
    return null;
  }

  const result = system === 'metric' ? parseMetric(text) : parseImperial(text);
  return result !== null && Number.isFinite(result) && result > 0 ? result : null;
}

function parseMetric(text: string): number | null {
  const match = METRIC_PATTERN.exec(text);
  if (!match?.groups) {
    return null;
  }
  const value = Number(match.groups['value'].replace(',', '.'));
  switch (match.groups['unit']?.toLowerCase()) {
    case 'mm':
      return roundMm(value);
    case 'cm':
      return roundMm(value * 10);
    case 'm':
      return metresToMm(value);
    default:
      // Bare numbers: small values are metres ("3.62"), large values are millimetres ("3620").
      return value < 100 ? metresToMm(value) : roundMm(value);
  }
}

function parseImperial(text: string): number | null {
  const match = IMPERIAL_PATTERN.exec(text);
  const groups = match?.groups;
  if (!groups || (!groups['feet'] && !groups['inches'] && !groups['num'])) {
    return null;
  }
  const feet = groups['feet'] ? Number(groups['feet']) : 0;
  const inches = groups['inches'] ? Number(groups['inches']) : 0;
  let fraction = 0;
  if (groups['num'] && groups['den']) {
    const den = Number(groups['den']);
    if (den === 0) {
      return null;
    }
    fraction = Number(groups['num']) / den;
  }
  return inchesToMm(feet * INCHES_PER_FOOT + inches + fraction);
}
