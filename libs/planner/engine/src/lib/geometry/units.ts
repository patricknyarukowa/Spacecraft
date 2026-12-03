/**
 * Lengths are stored in whole millimetres; people type and read them in metric or imperial. Parsing is forgiving
 * about spacing and units ("3.6", "3,6 m", "3600mm", "360 cm", "12' 4\"", "12ft 4in", "148 in") and returns null
 * for anything it can't read, so forms can show "Enter a length".
 */
export type LengthUnits = 'metric' | 'imperial';

const MM_PER_INCH = 25.4;
const MM_PER_FOOT = 304.8;

/** Bare numbers mean metres (metric) or feet (imperial): what people type for room sizes. */
export function parseLength(text: string, units: LengthUnits): number | null {
  const value = text.trim().toLowerCase().replace(/,/g, '.').replace(/\s+/g, ' ');
  if (value === '' || value.length > 32) return null;

  const imperial =
    /^(?:(\d+(?:\.\d+)?) ?(?:'|ft|feet|foot))? ?(?:(\d+(?:\.\d+)?) ?(?:"|in|inch|inches))?$/.exec(value);
  if (imperial && (imperial[1] !== undefined || imperial[2] !== undefined)) {
    const feet = Number(imperial[1] ?? 0);
    const inches = Number(imperial[2] ?? 0);
    return finite(feet * MM_PER_FOOT + inches * MM_PER_INCH);
  }

  const metric = /^(\d+(?:\.\d+)?) ?(mm|cm|m)?$/.exec(value);
  if (!metric) return null;
  const amount = Number(metric[1]);
  switch (metric[2]) {
    case 'mm':
      return finite(amount);
    case 'cm':
      return finite(amount * 10);
    case 'm':
      return finite(amount * 1000);
    default:
      return finite(units === 'metric' ? amount * 1000 : amount * MM_PER_FOOT);
  }
}

/** "3.62 m" or "11′ 10″" (to the nearest inch). Metric shows centimetre precision unless the value needs mm. */
export function formatLength(mm: number, units: LengthUnits): string {
  if (units === 'imperial') {
    const totalInches = Math.round(mm / MM_PER_INCH);
    const feet = Math.floor(totalInches / 12);
    const inches = totalInches % 12;
    return feet === 0 ? `${inches}″` : `${feet}′ ${inches}″`;
  }
  const metres = mm / 1000;
  const text = mm % 10 === 0 ? metres.toFixed(2) : metres.toFixed(3);
  return `${text} m`;
}

/** The value to put back in a text box for editing: no unit symbols, so it round-trips through {@link parseLength}. */
export function editableLength(mm: number, units: LengthUnits): string {
  if (units === 'imperial') {
    const totalInches = Math.round(mm / MM_PER_INCH);
    return `${Math.floor(totalInches / 12)}' ${totalInches % 12}"`;
  }
  return String(Number((mm / 1000).toFixed(3)));
}

/** Square metres or square feet, one decimal. */
export function formatArea(squareMm: number, units: LengthUnits): string {
  return units === 'imperial'
    ? `${(squareMm / (MM_PER_FOOT * MM_PER_FOOT)).toFixed(1)} sq ft`
    : `${(squareMm / 1_000_000).toFixed(1)} m²`;
}

function finite(mm: number): number | null {
  return Number.isFinite(mm) ? Math.round(mm) : null;
}
