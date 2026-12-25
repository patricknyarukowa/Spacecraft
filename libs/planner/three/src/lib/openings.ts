import type { RoomGeometry } from '@spacecraft/shared/models';
import {
  BoxGeometry,
  Color,
  DoubleSide,
  ExtrudeGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Path,
  PlaneGeometry,
  Shape,
  type Material,
} from 'three';

type Opening = RoomGeometry['openings'][number];

/** Scene units are metres. */
const MM = 0.001;

/** Sizes in mm (ADR-123). */
export const OPENING_SIZES = {
  /** Lining through the wall's thickness, inside the hole. */
  lining: 20,
  /** Architrave around a door on the room side. */
  architraveWidth: 60,
  architraveDepth: 15,
  leafThickness: 40,
  /** How far a hinged leaf stands open, in degrees, so a door reads as a door. */
  ajarDeg: 20,
  /** Share of its width a sliding door stands open. */
  slideOpen: 0.45,
  windowFrame: 50,
  windowFrameDepth: 60,
  glazingBar: 30,
  sillDepth: 40,
  sillThickness: 20,
  /** A casement wider than this gets a centre mullion; taller, a transom. */
  mullionFrom: 800,
  transomFrom: 1000,
  /** An entry door's glass light: share of the leaf's width, and from this height up to near the top. */
  entryLightWidth: 0.3,
  entryLightFrom: 900,
  /** A garage door's sections, set back from the room-side face. */
  garageSection: 500,
  garageSetBack: 60,
  /** An arch rises at most this share of the opening's height. */
  archMaxRise: 0.4,
  /** The strip on the floor where a wall was removed, and how far round it a click or tap still finds it. */
  threshold: 6,
  thresholdReach: 150,
} as const;

/**
 * Where an arched opening's curve starts (its springing line) and how high it rises, in mm. The arch is half an
 * ellipse as wide as the opening: a semicircle when the opening is tall enough, flatter when it is not.
 */
export function archProfile(
  widthMm: number,
  sillMm: number,
  topMm: number,
): { spring: number; rise: number } {
  const rise = Math.min(widthMm / 2, (topMm - sillMm) * OPENING_SIZES.archMaxRise);
  return { spring: topMm - rise, rise };
}

/** The outline of an opening's hole in wall-local metres: a rectangle, or a rectangle under an arch. */
export function openingHole(opening: Opening, ceilingMm: number): Path {
  const top = Math.min(opening.sillMm + opening.heightMm, ceilingMm - 1);
  const x0 = opening.offsetMm * MM;
  const x1 = (opening.offsetMm + opening.widthMm) * MM;
  const y0 = opening.sillMm * MM;
  const path = new Path();
  path.moveTo(x0, y0);
  path.lineTo(x1, y0);
  if (opening.type === 'passage' && opening.style === 'arch') {
    const { spring, rise } = archProfile(opening.widthMm, opening.sillMm, top);
    path.lineTo(x1, spring * MM);
    path.absellipse((x0 + x1) / 2, spring * MM, (x1 - x0) / 2, rise * MM, 0, Math.PI, false, 0);
  } else {
    path.lineTo(x1, top * MM);
    path.lineTo(x0, top * MM);
  }
  path.closePath();
  return path;
}

/** Names of an opening's parts, so tests and the stage can find them. */
export const OPENING_PART = {
  group: (id: string) => `opening:${id}`,
  glass: (id: string) => `glass:${id}`,
  leaf: (id: string, n: number) => `leaf:${id}:${n}`,
  frame: (id: string) => `frame:${id}`,
} as const;

/** Materials shared by every opening in one room, released with it. */
export interface OpeningMaterials {
  readonly frame: Material;
  readonly leaf: Material;
  /** An entry door's painted leaf (ADR-131). */
  readonly entry: Material;
  /** A garage door's sections. */
  readonly garage: Material;
  readonly handle: Material;
  readonly glass: Material;
}

export function openingMaterials(): OpeningMaterials {
  return {
    frame: new MeshStandardMaterial({ color: new Color('#f4f1ec'), roughness: 0.6, metalness: 0 }),
    leaf: new MeshStandardMaterial({ color: new Color('#b08a64'), roughness: 0.55, metalness: 0 }),
    entry: new MeshStandardMaterial({ color: new Color('#4f5b52'), roughness: 0.5, metalness: 0 }),
    garage: new MeshStandardMaterial({ color: new Color('#d9d6d0'), roughness: 0.5, metalness: 0.1 }),
    handle: new MeshStandardMaterial({ color: new Color('#9a9a96'), roughness: 0.3, metalness: 0.8 }),
    glass: new MeshStandardMaterial({
      color: new Color('#e6f0f5'),
      transparent: true,
      opacity: 0.12,
      roughness: 0.05,
      metalness: 0,
      side: DoubleSide,
      depthWrite: false,
    }),
  };
}

/** The wall an opening sits in, in wall-local millimetres. */
export interface OpeningWall {
  readonly lengthMm: number;
  readonly thicknessMm: number;
  readonly ceilingMm: number;
}

/**
 * An opening's frame, leaves, glazing bars and glass (ADR-123) in wall-local metres: x along the wall from its
 * start, y up from the floor, z outward from the room-side face (the room is at negative z). Doors hinge at the
 * wall's start for `hinge: left`, as on the 2D plan, and stand ajar into the room for `swing: in`.
 */
export function buildOpening(opening: Opening, wall: OpeningWall, materials: OpeningMaterials): Group {
  const group = new Group();
  group.name = OPENING_PART.group(opening.id);
  const top = Math.min(opening.sillMm + opening.heightMm, wall.ceilingMm - 1);
  const ctx: Ctx = {
    opening,
    wall,
    materials,
    group,
    top,
    start: opening.offsetMm,
    end: opening.offsetMm + opening.widthMm,
  };

  if (opening.type === 'window') {
    window(ctx);
  } else if (opening.type === 'passage' && opening.style === 'arch') {
    archLining(ctx);
  } else {
    lining(ctx);
    if (opening.type === 'door') {
      const style = opening.style ?? 'single';
      if (style === 'garage') {
        garageDoor(ctx);
      } else {
        architrave(ctx);
        if (style === 'sliding') slidingDoor(ctx);
        else hingedDoor(ctx, style === 'double', style === 'entry');
      }
    }
  }
  return group;
}

/**
 * Where a wall was removed (its opening takes the whole wall out): no frame, just a flat strip on the floor along the
 * wall's line, so the two floors meet and the place can still be found, selected and given its wall back. A wider unseen
 * pad round the strip takes clicks and taps. Wall-local metres, as {@link buildOpening}, between `innerMm` and
 * `outerMm` outward from the room-side face.
 */
export function buildThreshold(
  openingId: string,
  size: { readonly lengthMm: number; readonly innerMm: number; readonly outerMm: number },
  materials: OpeningMaterials,
): Group {
  const group = new Group();
  group.name = OPENING_PART.group(openingId);
  const { lengthMm, innerMm, outerMm } = size;
  const strip = box(
    0,
    0,
    innerMm,
    lengthMm,
    OPENING_SIZES.threshold,
    outerMm,
    materials.frame,
    OPENING_PART.frame(openingId),
  );
  if (strip) strip.castShadow = false;
  const reach = OPENING_SIZES.thresholdReach;
  const pad = box(
    0,
    0,
    innerMm - reach,
    lengthMm,
    OPENING_SIZES.threshold,
    outerMm + reach,
    new MeshBasicMaterial({ visible: false }),
  );
  if (pad) pad.castShadow = false;
  add(group, strip, pad);
  return group;
}

interface Ctx {
  readonly opening: Opening;
  readonly wall: OpeningWall;
  readonly materials: OpeningMaterials;
  readonly group: Group;
  /** Top of the hole, mm. */
  readonly top: number;
  readonly start: number;
  readonly end: number;
}

/** A box from (x0, y0, z0) to (x1, y1, z1) in mm, as a mesh in metres. */
function box(
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
  material: Material,
  name = '',
): Mesh | null {
  const w = x1 - x0;
  const h = y1 - y0;
  const d = z1 - z0;
  if (w <= 0 || h <= 0 || d <= 0) return null;
  const mesh = new Mesh(new BoxGeometry(w * MM, h * MM, d * MM), material);
  mesh.position.set(((x0 + x1) / 2) * MM, ((y0 + y1) / 2) * MM, ((z0 + z1) / 2) * MM);
  mesh.name = name;
  mesh.castShadow = true;
  return mesh;
}

function add(parent: Group, ...meshes: (Mesh | null)[]): void {
  for (const mesh of meshes) if (mesh) parent.add(mesh);
}

/** Jambs and head lining the hole through the wall. */
function lining({ group, start, end, top, opening, wall, materials }: Ctx): void {
  const l = OPENING_SIZES.lining;
  const t = wall.thicknessMm;
  const name = OPENING_PART.frame(opening.id);
  add(
    group,
    box(start, opening.sillMm, 0, start + l, top, t, materials.frame, name),
    box(end - l, opening.sillMm, 0, end, top, t, materials.frame, name),
    box(start, top - l, 0, end, top, t, materials.frame, name),
  );
}

/** Architrave on the room side, kept on the wall and under the ceiling. */
function architrave({ group, start, end, top, opening, wall, materials }: Ctx): void {
  const a = OPENING_SIZES.architraveWidth;
  const d = OPENING_SIZES.architraveDepth;
  const left = Math.max(0, start - a);
  const right = Math.min(wall.lengthMm, end + a);
  const head = Math.min(top + a, wall.ceilingMm - 1);
  const name = OPENING_PART.frame(opening.id);
  add(
    group,
    box(left, opening.sillMm, -d, start, head, 0, materials.frame, name),
    box(end, opening.sillMm, -d, right, head, 0, materials.frame, name),
    box(start, top, -d, end, head, 0, materials.frame, name),
  );
}

/** Jambs up to the springing line and a curved lining under the arch, through the wall's thickness. */
function archLining({ group, start, end, top, opening, wall, materials }: Ctx): void {
  const l = OPENING_SIZES.lining;
  const t = wall.thicknessMm;
  const name = OPENING_PART.frame(opening.id);
  const { spring, rise } = archProfile(end - start, opening.sillMm, top);
  add(
    group,
    box(start, opening.sillMm, 0, start + l, spring, t, materials.frame, name),
    box(end - l, opening.sillMm, 0, end, spring, t, materials.frame, name),
  );
  const cx = ((start + end) / 2) * MM;
  const rx = ((end - start) / 2) * MM;
  const band = new Shape();
  band.absellipse(cx, spring * MM, rx, rise * MM, 0, Math.PI, false, 0);
  band.absellipse(cx, spring * MM, rx - l * MM, Math.max(rise - l, 1) * MM, Math.PI, 0, true, 0);
  band.closePath();
  const mesh = new Mesh(
    new ExtrudeGeometry(band, { depth: t * MM, bevelEnabled: false, curveSegments: 24 }),
    materials.frame,
  );
  mesh.name = name;
  mesh.castShadow = true;
  group.add(mesh);
}

/** A closed sectional garage door just behind the room-side face, its sections split by narrow grooves. */
function garageDoor({ opening, group, materials, start, end, top, wall }: Ctx): void {
  const l = OPENING_SIZES.lining;
  const z0 = OPENING_SIZES.garageSetBack;
  const z1 = Math.min(wall.thicknessMm - 5, z0 + OPENING_SIZES.leafThickness);
  const bottom = opening.sillMm;
  const height = top - l - bottom;
  const count = Math.max(1, Math.round(height / OPENING_SIZES.garageSection));
  const each = height / count;
  const pivot = new Group();
  pivot.name = OPENING_PART.leaf(opening.id, 1);
  for (let i = 0; i < count; i++) {
    add(
      pivot,
      box(start + l, bottom + i * each, z0, end - l, bottom + (i + 1) * each - 12, z1, materials.garage),
    );
  }
  // A handle near the bottom, on the room side.
  const middle = (start + end) / 2;
  add(pivot, box(middle - 80, bottom + 250, z0 - 25, middle + 80, bottom + 280, z0, materials.handle));
  group.add(pivot);
}

/** One leaf (or two) hinged at the jambs, standing ajar. An entry door's leaf is darker, with a tall glass light. */
function hingedDoor(ctx: Ctx, double: boolean, entry = false): void {
  const { opening, group, materials, start, end, top } = ctx;
  const l = OPENING_SIZES.lining;
  const thickness = OPENING_SIZES.leafThickness;
  const clear = end - start - 2 * l;
  const height = top - opening.sillMm - l;
  const inward = (opening.door?.swing ?? 'in') === 'in';
  const hingeAtStart = (opening.door?.hinge ?? 'left') === 'left';
  const ajar = (OPENING_SIZES.ajarDeg * Math.PI) / 180;
  const leaves = double
    ? [
        { at: start + l, towardsEnd: true, width: clear / 2 },
        { at: end - l, towardsEnd: false, width: clear / 2 },
      ]
    : [{ at: hingeAtStart ? start + l : end - l, towardsEnd: hingeAtStart, width: clear }];

  leaves.forEach((leaf, i) => {
    const pivot = new Group();
    pivot.name = OPENING_PART.leaf(opening.id, i + 1);
    // Hinged on the face it opens towards: the room side for an inward door.
    pivot.position.set(leaf.at * MM, opening.sillMm * MM, inward ? 0 : ctx.wall.thicknessMm * MM);
    const z0 = inward ? 0 : -thickness;
    const z1 = inward ? thickness : 0;
    const x0 = leaf.towardsEnd ? 0 : -leaf.width;
    const x1 = leaf.towardsEnd ? leaf.width : 0;
    if (entry) {
      // Solid below and round a glass light set towards the hinge side, so it reads as a front door.
      const lightW = leaf.width * OPENING_SIZES.entryLightWidth;
      const lx0 = leaf.towardsEnd ? x0 + 120 : x1 - 120 - lightW;
      const lx1 = lx0 + lightW;
      const ly0 = Math.min(OPENING_SIZES.entryLightFrom, height - 400);
      const ly1 = height - 150;
      add(
        pivot,
        box(x0, 0, z0, x1, ly0, z1, materials.entry),
        box(x0, ly1, z0, x1, height, z1, materials.entry),
        box(x0, ly0, z0, lx0, ly1, z1, materials.entry),
        box(lx1, ly0, z0, x1, ly1, z1, materials.entry),
      );
      const pane = glass(opening.id, lx0, lx1, ly0, ly1, (z0 + z1) / 2, materials.glass);
      if (pane) pivot.add(pane);
    } else {
      add(pivot, box(x0, 0, z0, x1, height, z1, materials.leaf));
    }
    // Handles on both faces near the free edge, 1 m up.
    const free = leaf.towardsEnd ? leaf.width - 70 : -leaf.width + 70;
    add(
      pivot,
      box(free - 60, 990, z0 - 20, free + 60, 1010, z0, materials.handle),
      box(free - 60, 990, z1, free + 60, 1010, z1 + 20, materials.handle),
    );
    // Rotating about y by +angle turns +x towards -z (into the room): mirror for the other hinge and swing.
    pivot.rotation.y = ajar * (leaf.towardsEnd ? 1 : -1) * (inward ? 1 : -1);
    group.add(pivot);
  });
}

/** A panel on a track on the room side, slid part open towards the hinge side. */
function slidingDoor({ opening, group, materials, start, end, top, wall }: Ctx): void {
  const width = end - start;
  const height = top - opening.sillMm - 10;
  const towardsStart = (opening.door?.hinge ?? 'left') === 'left';
  const shift = width * OPENING_SIZES.slideOpen * (towardsStart ? -1 : 1);
  const x0 = Math.max(0, start + shift);
  const x1 = Math.min(wall.lengthMm, end + shift);
  const pivot = new Group();
  pivot.name = OPENING_PART.leaf(opening.id, 1);
  add(pivot, box(x0, opening.sillMm, -70, x1, opening.sillMm + height, -30, materials.leaf));
  const handle = towardsStart ? x1 - 80 : x0 + 80;
  add(pivot, box(handle - 10, 900, -90, handle + 10, 1150, -70, materials.handle));
  group.add(pivot);
  const trackStart = Math.max(0, Math.min(start, x0));
  const trackEnd = Math.min(wall.lengthMm, Math.max(end, x1));
  const head = Math.min(top + 50, wall.ceilingMm - 1);
  add(group, box(trackStart, top, -80, trackEnd, head, 0, materials.frame, OPENING_PART.frame(opening.id)));
}

/** Frame, glazing bars by style, clear glass and a sill board. */
function window(ctx: Ctx): void {
  const { opening, group, materials, start, end, top, wall } = ctx;
  const f = OPENING_SIZES.windowFrame;
  const mid = wall.thicknessMm / 2;
  const z0 = mid - OPENING_SIZES.windowFrameDepth / 2;
  const z1 = mid + OPENING_SIZES.windowFrameDepth / 2;
  const sill = opening.sillMm;
  const name = OPENING_PART.frame(opening.id);
  add(
    group,
    box(start, sill, z0, start + f, top, z1, materials.frame, name),
    box(end - f, sill, z0, end, top, z1, materials.frame, name),
    box(start, sill, z0, end, sill + f, z1, materials.frame, name),
    box(start, top - f, z0, end, top, z1, materials.frame, name),
  );

  const style = opening.style ?? 'casement';
  const inner = { x0: start + f, x1: end - f, y0: sill + f, y1: top - f };
  const bar = OPENING_SIZES.glazingBar;
  const centre = (start + end) / 2;
  if (style === 'sliding') {
    // Two sashes, one behind the other, overlapping at the middle.
    add(
      group,
      box(centre - bar, inner.y0, z0, centre + bar, inner.y1, mid, materials.frame, name),
      glass(opening.id, inner.x0, centre + bar, inner.y0, inner.y1, mid - 15, materials.glass),
      glass(opening.id, centre - bar, inner.x1, inner.y0, inner.y1, mid + 15, materials.glass),
    );
  } else {
    if (style === 'casement' && end - start >= OPENING_SIZES.mullionFrom) {
      add(
        group,
        box(centre - bar / 2, inner.y0, z0 + 10, centre + bar / 2, inner.y1, z1 - 10, materials.frame, name),
      );
    }
    if (style === 'casement' && opening.heightMm >= OPENING_SIZES.transomFrom) {
      const y = inner.y0 + (inner.y1 - inner.y0) * 0.7;
      add(group, box(inner.x0, y - bar / 2, z0 + 10, inner.x1, y + bar / 2, z1 - 10, materials.frame, name));
    }
    add(group, glass(opening.id, inner.x0, inner.x1, inner.y0, inner.y1, mid, materials.glass));
  }

  if (sill > 0) {
    add(
      group,
      box(
        Math.max(0, start - 40),
        sill - OPENING_SIZES.sillThickness,
        -OPENING_SIZES.sillDepth,
        Math.min(wall.lengthMm, end + 40),
        sill,
        mid,
        materials.frame,
        name,
      ),
    );
  }
}

function glass(
  id: string,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z: number,
  material: Material,
): Mesh | null {
  if (x1 <= x0 || y1 <= y0) return null;
  const pane = new Mesh(new PlaneGeometry((x1 - x0) * MM, (y1 - y0) * MM), material);
  pane.position.set(((x0 + x1) / 2) * MM, ((y0 + y1) / 2) * MM, z * MM);
  pane.name = OPENING_PART.glass(id);
  pane.renderOrder = 1;
  return pane;
}
