import type {
  SceneDocument,
  SceneFinishes,
  SceneItem,
  SceneMeasure,
  WallFinish,
} from '@spacecraft/shared/models';
import {
  type CatalogueBounds,
  type CatalogueLookup,
  LIGHTING_MODES,
  SCENE_FLOOR_MATERIALS,
  SCENE_LIMITS,
  SHEENS,
  WALL_FINISH_KINDS,
} from './limits';

const L = SCENE_LIMITS;
const ID_PATTERN = /^[a-z0-9]{1,16}$/;
const COLOUR_PATTERN = /^#[0-9A-Fa-f]{6}$/;

/** True when the text has the angle brackets of markup or a control character (C#'s char.IsControl, category Cc). */
function notPlain(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c <= 0x1f || (c >= 0x7f && c <= 0x9f) || c === 0x3c || c === 0x3e) return true;
  }
  return false;
}

/**
 * SceneDocument v2 validation: the same rules, order and messages as the server's `SceneDocumentValidator`, checked
 * against the shared cases in `fixtures/scene-document/cases.json`. Structure and bounds only: an item outside the
 * walls or overlapping another is a planner warning (see layout.ts), never an error. Empty when valid.
 */
export function validateScene(scene: SceneDocument, catalogue: CatalogueLookup): string[] {
  if (scene.schemaVersion !== L.schemaVersion && scene.schemaVersion !== L.previousSchemaVersion) {
    return [`schemaVersion must be ${L.previousSchemaVersion} or ${L.schemaVersion}.`];
  }

  // Not a server rule: the server's JSON binding refuses fractions outright. The planner rounds, so this catches bugs.
  if (!wholeNumbers(scene)) {
    return ['Positions, sizes and angles must be whole numbers.'];
  }

  const items = scene.items ?? [];
  if (items.length > L.maxItems) {
    return [`A design can have at most ${L.maxItems} items.`];
  }
  if (items.some((i) => typeof i?.id !== 'string' || !ID_PATTERN.test(i.id))) {
    return ['Item ids must be 1-16 lowercase letters or digits.'];
  }
  if (new Set(items.map((i) => i.id)).size !== items.length) {
    return ['Item ids must be unique.'];
  }

  const errors: string[] = [];
  validateFinishes(scene.finishes, errors);
  for (const item of items) {
    validateItem(item, catalogue, errors);
  }
  if (!scene.lighting || !(LIGHTING_MODES as readonly string[]).includes(scene.lighting.mode ?? '')) {
    errors.push('lighting.mode must be day or evening.');
  }
  validateMeasures(scene.measures, errors);
  return errors;
}

function validateMeasures(measures: readonly SceneMeasure[] | null | undefined, errors: string[]): void {
  if (measures === null || measures === undefined) {
    return;
  }
  if (measures.length > L.maxMeasures) {
    errors.push(`A design can have at most ${L.maxMeasures} measurements.`);
    return;
  }
  if (measures.some((m) => typeof m?.id !== 'string' || !ID_PATTERN.test(m.id))) {
    errors.push('Measurement ids must be 1-16 lowercase letters or digits.');
    return;
  }
  if (new Set(measures.map((m) => m.id)).size !== measures.length) {
    errors.push('Measurement ids must be unique.');
    return;
  }
  const far = (v: number): boolean => Math.abs(v) > L.maxCoordinateMm;
  for (const m of measures) {
    if (!m.a || !m.b || far(m.a.x) || far(m.a.y) || far(m.b.x) || far(m.b.y)) {
      errors.push(`Measurement ${m.id} is more than ${L.maxCoordinateMm / 1000} m from the origin.`);
    } else if (Math.hypot(m.b.x - m.a.x, m.b.y - m.a.y) < L.minMeasureLengthMm) {
      errors.push(`Measurement ${m.id} must be at least ${L.minMeasureLengthMm} mm long.`);
    }
  }
}

/**
 * As the server stores it: the current schema version, colours in upper case and labels without surrounding spaces;
 * everything else unchanged.
 */
export function normaliseScene(scene: SceneDocument): SceneDocument {
  const wall = (f: WallFinish): WallFinish => ({ ...f, colour: f.colour.toUpperCase() });
  const { finishes } = scene;
  return {
    ...scene,
    schemaVersion: L.schemaVersion,
    items: scene.items.map((i) => (typeof i.label === 'string' ? { ...i, label: i.label.trim() } : i)),
    finishes: {
      ...finishes,
      wallDefault: wall(finishes.wallDefault),
      walls: Object.fromEntries(Object.entries(finishes.walls).map(([id, f]) => [id, wall(f)])),
      ceiling: { colour: finishes.ceiling.colour.toUpperCase() },
    },
  };
}

function validateFinishes(finishes: SceneFinishes | null | undefined, errors: string[]): void {
  if (!finishes) {
    errors.push('finishes is required.');
    return;
  }
  validateWallFinish(finishes.wallDefault, 'The default wall finish', errors);

  const walls = finishes.walls ?? {};
  const keys = Object.keys(walls);
  if (keys.length > L.maxWallFinishes) {
    errors.push(`A design can set at most ${L.maxWallFinishes} wall finishes.`);
  } else if (keys.some((k) => !ID_PATTERN.test(k))) {
    errors.push('Wall finish keys must be wall ids.');
  } else {
    for (const id of [...keys].sort(ordinal)) {
      validateWallFinish(walls[id], `The finish for wall ${id}`, errors);
    }
  }

  const floor = finishes.floor;
  if (!floor || !SCENE_FLOOR_MATERIALS.includes(floor.materialId ?? '')) {
    errors.push('The floor material is not available.');
  } else if (floor.rotationDeg < 0 || floor.rotationDeg > 359) {
    errors.push('The floor rotation must be between 0 and 359 degrees.');
  }

  if (!finishes.ceiling || !isColour(finishes.ceiling.colour)) {
    errors.push('The ceiling colour must be a hex colour like #FFFFFF.');
  }
}

function validateWallFinish(finish: WallFinish | null | undefined, label: string, errors: string[]): void {
  if (!finish || !(WALL_FINISH_KINDS as readonly string[]).includes(finish.kind ?? '')) {
    errors.push(`${label} must be paint or photo.`);
  } else if (!isColour(finish.colour)) {
    errors.push(`${label} needs a hex colour like #F2EEE8.`);
  } else if (!(SHEENS as readonly string[]).includes(finish.sheen ?? '')) {
    errors.push(`${label} needs a sheen of matte, satin or gloss.`);
  }
}

function validateItem(item: SceneItem, catalogue: CatalogueLookup, errors: string[]): void {
  const bounds = catalogue(item.catalogueItemId);
  if (!bounds) {
    errors.push(`Item ${item.id} uses a catalogue item that does not exist.`);
    return;
  }
  if (item.variant !== null && item.variant !== undefined && !bounds.variants.includes(item.variant)) {
    errors.push(`Item ${item.id} uses a variant its catalogue item does not offer.`);
  }

  const p = item.position;
  if (!p || Math.abs(p.x) > L.maxCoordinateMm || Math.abs(p.y) > L.maxCoordinateMm) {
    errors.push(`Item ${item.id} is more than ${L.maxCoordinateMm / 1000} m from the origin.`);
  } else if (p.elevationMm < 0 || p.elevationMm > L.maxElevationMm) {
    errors.push(`Item ${item.id} must be between 0 and ${L.maxElevationMm} mm above the floor.`);
  }

  if (item.rotationDeg < 0 || item.rotationDeg > 359) {
    errors.push(`Item ${item.id} rotation must be between 0 and 359 degrees.`);
  }

  const size = item.dimensionsMm;
  if (
    !size ||
    !withinScale(size.w, bounds.widthMm, bounds) ||
    !withinScale(size.d, bounds.depthMm, bounds) ||
    !withinScale(size.h, bounds.heightMm, bounds)
  ) {
    errors.push(
      `Item ${item.id} must stay between ${scale(bounds.minScale)}x and ${scale(bounds.maxScale)}x its catalogue size.`,
    );
  }

  if (item.label !== null && item.label !== undefined) {
    const label = String(item.label).trim();
    if (label.length === 0 || label.length > L.maxLabelLength) {
      errors.push(`Item ${item.id} label must be 1 to ${L.maxLabelLength} characters.`);
    } else if (notPlain(label)) {
      errors.push(`Item ${item.id} label must be plain text, without < or > or control characters.`);
    }
  }
}

/** Why a label can't be used, in the validator's words without the item id; null when it can. */
export function labelProblem(label: string): string | null {
  const text = label.trim();
  if (text.length === 0 || text.length > L.maxLabelLength) return `Use 1 to ${L.maxLabelLength} characters.`;
  if (notPlain(text)) return 'Use plain text, without < or >.';
  return null;
}

/** The smallest and largest size each axis may take, in whole millimetres. */
export function scaleRange(
  baseMm: number,
  bounds: Pick<CatalogueBounds, 'minScale' | 'maxScale'>,
): [number, number] {
  return [Math.ceil(baseMm * bounds.minScale - 1e-9), Math.floor(baseMm * bounds.maxScale + 1e-9)];
}

function withinScale(value: number, baseMm: number, bounds: CatalogueBounds): boolean {
  return (
    value >= baseMm * bounds.minScale - L.resizeToleranceMm &&
    value <= baseMm * bounds.maxScale + L.resizeToleranceMm
  );
}

/** C#'s "0.##" format: at most two decimals, no trailing zeros. */
const scale = (value: number): string => String(Number(value.toFixed(2)));

const isColour = (value: string | null | undefined): boolean =>
  typeof value === 'string' && COLOUR_PATTERN.test(value);

const ordinal = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function wholeNumbers(scene: SceneDocument): boolean {
  const whole = (n: unknown) => typeof n !== 'number' || Number.isInteger(n);
  return (
    whole(scene.finishes?.floor?.rotationDeg) &&
    (scene.items ?? []).every(
      (i) =>
        whole(i?.position?.x) &&
        whole(i?.position?.y) &&
        whole(i?.position?.elevationMm) &&
        whole(i?.rotationDeg) &&
        whole(i?.dimensionsMm?.w) &&
        whole(i?.dimensionsMm?.d) &&
        whole(i?.dimensionsMm?.h),
    ) &&
    (scene.measures ?? []).every((m) => whole(m?.a?.x) && whole(m?.a?.y) && whole(m?.b?.x) && whole(m?.b?.y))
  );
}
