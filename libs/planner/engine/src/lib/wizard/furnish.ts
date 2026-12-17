import type { RoomGeometry, SceneDocument, SceneItem } from '@spacecraft/shared/models';
import { wallFrames, type WallFrame } from '../geometry/edit';
import type { Point } from '../geometry/math';
import { normaliseDegrees, type PlaceableItem } from '../scene/edit';
import {
  FLOOR_COVERING_MAX_HEIGHT_MM,
  footprint,
  footprintsOverlap,
  insideRoom,
  roomCentre,
  roomPolygon,
  type Footprint,
} from '../scene/layout';
import { seededRandom, shuffled, type Random } from './random';
import {
  WIZARD_RULES,
  type PiecePlacement,
  type WallPreference,
  type WizardLevel,
  type WizardPiece,
  type WizardRoomType,
} from './rules';
import { SEED_ITEMS } from './seed-items.generated';

/**
 * The room wizard's furnishing (PLAN 19.2, ADR-137): our own rules, run on the device. Each room type's pieces are
 * placed in order with the engine's footprints and overlap checks, keeping these clear:
 * - the floor inside each door and doorway, as deep as the door is wide and at least {@link WIZARD_CLEARANCES}.doorwayMm;
 * - the space in front of each window, for anything taller than its sill;
 * - a walkway in front of the pieces that need one (beds, sofas, wardrobes, drawers, kitchen runs), which only that
 *   piece's own companions (its coffee table, its chairs) may stand in.
 * Rugs and mats lie flat, so only the walls limit them. A piece that doesn't fit is left out and named.
 */
export const WIZARD_CLEARANCES = {
  doorwayMm: 900,
  /** How far "in front of a window" reaches into the room. */
  windowDepthMm: 500,
  /** Walkways are kept clear of anything that starts below this height; a wall shelf above may overhang. */
  walkwayTopMm: 1200,
  /** The space left between an item's back and its wall. */
  wallGapMm: 10,
} as const;

/** Positions scoring within this of the best are equally good, and the seed picks one. */
const EQUALLY_GOOD = 0.15;
/** How many anchor positions are tried before settling for a layout that leaves something out. */
const ANCHOR_TRIES = 6;
const SLIDE_STEP_MM = 50;
/** How far from the middle a piece placed in the middle of the room may move to fit. */
const CENTRE_SEARCH_MM = 2000;
const CENTRE_STEP_MM = 100;

export interface WizardCatalogueItem extends PlaceableItem {
  readonly name: string;
}

/** The catalogue as the wizard sees it: active items by id. */
export type WizardCatalogue = (catalogueItemId: string) => WizardCatalogueItem | undefined;

/** The seeded catalogue at its seeded sizes (tests, and previews before the live catalogue has loaded). */
export function seedCatalogue(): WizardCatalogue {
  const byId = new Map<string, WizardCatalogueItem>(Object.values(SEED_ITEMS).map((i) => [i.id, i]));
  return (id) => byId.get(id);
}

/** Catalogue items for the wizard from the live catalogue: retired items are left out. */
export function wizardCatalogue(
  items: readonly (PlaceableItem & { readonly name: string; readonly isActive: boolean })[],
): WizardCatalogue {
  const byId = new Map(items.filter((i) => i.isActive).map((i) => [i.id, i]));
  return (id) => byId.get(id);
}

export interface WizardPlacement {
  readonly itemId: string;
  readonly pieceId: string;
  /** Clear floor kept in front of it; 0 when none. */
  readonly walkwayMm: number;
  /** Items whose walkway this one may stand in: the piece it belongs with, and that piece's own. */
  readonly companionOf: readonly string[];
}

export interface FurnishInput {
  readonly roomType: WizardRoomType;
  readonly geometry: RoomGeometry;
  readonly level: WizardLevel;
  readonly seed: number;
  readonly catalogue: WizardCatalogue;
  /** The design to furnish; its items are replaced, its finishes kept. */
  readonly scene: SceneDocument;
}

export interface FurnishResult {
  readonly scene: SceneDocument;
  readonly placements: readonly WizardPlacement[];
  /** Names of the pieces that didn't fit ("Wardrobe"), in rule order. */
  readonly leftOut: readonly string[];
}

/** The pieces a level places. */
export function wizardPieces(roomType: WizardRoomType, level: WizardLevel): readonly WizardPiece[] {
  if (level === 'empty') {
    return [];
  }
  return WIZARD_RULES[roomType].filter((p) => level === 'full' || p.level === 'essentials');
}

export function furnishRoom(input: FurnishInput): FurnishResult {
  const pieces = wizardPieces(input.roomType, input.level);
  if (pieces.length === 0) {
    return { scene: { ...input.scene, items: [] }, placements: [], leftOut: [] };
  }
  let best: Attempt | null = null;
  for (let attempt = 0; attempt < ANCHOR_TRIES; attempt++) {
    const result = runAttempt(input, pieces, attempt);
    if (!best || result.leftOut.length < best.leftOut.length) {
      best = result;
    }
    if (result.leftOut.length === 0 || attempt + 1 >= result.anchorChoices) {
      break;
    }
  }
  const layout = best as Attempt;
  return {
    scene: { ...input.scene, items: layout.placed.map((p) => p.item) },
    placements: layout.placed.map((p) => ({
      itemId: p.item.id,
      pieceId: p.pieceId,
      walkwayMm: p.walkwayMm,
      companionOf: p.ancestors,
    })),
    leftOut: layout.leftOut,
  };
}

// ---------------------------------------------------------------------------------------------------------------

interface WallSpot {
  readonly id: string;
  /** Start and end along the wall, from its first corner. */
  readonly s0: number;
  readonly s1: number;
  /** Which way a run carries on: 1 towards the wall's last corner, -1 back towards its first. */
  readonly dir: 1 | -1;
}

interface Placed {
  readonly item: SceneItem;
  readonly f: Footprint;
  readonly pieceId: string;
  readonly tags: readonly string[];
  readonly walkwayMm: number;
  readonly ancestors: readonly string[];
  readonly floorCovering: boolean;
  readonly wall: WallSpot | null;
}

interface Zone {
  readonly f: Footprint;
  readonly bottom: number;
  readonly top: number;
  /** The item whose walkway this is; null for doors and windows. */
  readonly ownerId: string | null;
}

interface Candidate {
  readonly centre: Point;
  readonly rotationDeg: number;
  readonly elevationMm: number;
  readonly score: number;
  readonly wall: WallSpot | null;
}

interface Slot {
  readonly candidates: readonly Candidate[];
  readonly ancestors: readonly string[];
}

interface Attempt {
  readonly placed: Placed[];
  readonly leftOut: string[];
  /** How many positions the anchor could take; no point trying more attempts than that. */
  anchorChoices: number;
}

interface Room {
  readonly geometry: RoomGeometry;
  readonly polygon: Point[];
  readonly frames: WallFrame[];
  readonly doorCentres: Point[];
  readonly diagonal: number;
  readonly longestWall: number;
  readonly fixedZones: Zone[];
}

const RAD = Math.PI / 180;
const round = Math.round;
const rangesOverlap = (a0: number, a1: number, b0: number, b1: number) =>
  Math.min(a1, b1) - Math.max(a0, b0) > 0;
const add = (p: Point, d: Point, k: number): Point => ({ x: p.x + d.x * k, y: p.y + d.y * k });
const inward = (f: WallFrame): Point => ({ x: -f.nx, y: -f.ny });
const along = (f: WallFrame): Point => ({ x: f.ux, y: f.uy });

/** The rotation that puts an item's back against a wall with outward normal (nx, ny). */
function backTo(nx: number, ny: number): number {
  return Math.atan2(-nx, ny) / RAD;
}

function roomFacts(geometry: RoomGeometry): Room {
  const frames = wallFrames(geometry);
  const polygon = roomPolygon(geometry);
  const xs = polygon.map((p) => p.x);
  const ys = polygon.map((p) => p.y);
  const diagonal = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) || 1;
  const fixedZones: Zone[] = [];
  const doorCentres: Point[] = [];
  for (const o of geometry.openings) {
    const frame = frames.find((f) => f.wall.id === o.wallId);
    if (!frame) {
      continue;
    }
    const mid = add(frame.from, along(frame), o.offsetMm + o.widthMm / 2);
    const rotation = backTo(frame.nx, frame.ny);
    if (o.type === 'window') {
      const depth = WIZARD_CLEARANCES.windowDepthMm;
      fixedZones.push({
        f: footprint(add(mid, inward(frame), depth / 2), rotation, o.widthMm, depth),
        bottom: o.sillMm,
        top: o.sillMm + o.heightMm,
        ownerId: null,
      });
    } else {
      const depth = Math.max(o.widthMm, WIZARD_CLEARANCES.doorwayMm);
      doorCentres.push(mid);
      fixedZones.push({
        f: footprint(add(mid, inward(frame), depth / 2), rotation, o.widthMm, depth),
        bottom: 0,
        top: o.sillMm + o.heightMm,
        ownerId: null,
      });
    }
  }
  return {
    geometry,
    polygon,
    frames,
    doorCentres,
    diagonal,
    longestWall: Math.max(...frames.map((f) => f.length), 1),
    fixedZones,
  };
}

function walkwayFootprint(f: Footprint, rotationDeg: number, walkwayMm: number): Footprint {
  return footprint(add(f.centre, f.v, -(f.halfD + walkwayMm / 2)), rotationDeg, f.halfW * 2, walkwayMm);
}

class Layout {
  readonly placed: Placed[] = [];
  private readonly zones: Zone[];

  constructor(readonly room: Room) {
    this.zones = [...room.fixedZones];
  }

  /** The footprint when the item fits there, by the rules above; otherwise null. */
  fits(
    c: Candidate,
    item: WizardCatalogueItem,
    walkwayMm: number,
    ancestors: readonly string[],
  ): Footprint | null {
    const bottom = c.elevationMm;
    const top = bottom + item.heightMm;
    if (top > this.room.geometry.ceilingHeightMm) {
      return null;
    }
    const f = footprint(c.centre, c.rotationDeg, item.widthMm, item.depthMm);
    if (!insideRoom(f, this.room.polygon)) {
      return null;
    }
    if (!isFlat(bottom, item.heightMm)) {
      for (const p of this.placed) {
        const pb = p.item.position.elevationMm;
        if (
          !p.floorCovering &&
          rangesOverlap(bottom, top, pb, pb + p.item.dimensionsMm.h) &&
          footprintsOverlap(f, p.f)
        ) {
          return null;
        }
      }
      for (const z of this.zones) {
        if (z.ownerId && ancestors.includes(z.ownerId)) {
          continue;
        }
        if (rangesOverlap(bottom, top, z.bottom, z.top) && footprintsOverlap(f, z.f)) {
          return null;
        }
      }
    }
    if (walkwayMm > 0) {
      const zone = walkwayFootprint(f, c.rotationDeg, walkwayMm);
      if (!insideRoom(zone, this.room.polygon)) {
        return null;
      }
      for (const p of this.placed) {
        if (
          !p.floorCovering &&
          p.item.position.elevationMm < WIZARD_CLEARANCES.walkwayTopMm &&
          footprintsOverlap(zone, p.f)
        ) {
          return null;
        }
      }
    }
    return f;
  }

  /** True when the item would stand in front of a window (allowed for low items, but not preferred). */
  byWindow(c: Candidate, item: WizardCatalogueItem): boolean {
    const f = footprint(c.centre, c.rotationDeg, item.widthMm, item.depthMm);
    return this.room.fixedZones.some((z) => z.bottom > 0 && footprintsOverlap(f, z.f));
  }

  place(
    c: Candidate,
    f: Footprint,
    item: WizardCatalogueItem,
    piece: WizardPiece,
    ancestors: readonly string[],
  ): Placed {
    const sceneItem: SceneItem = {
      id: `i${this.placed.length + 1}`,
      catalogueItemId: item.id,
      variant: item.variants[0] ?? null,
      position: { x: c.centre.x, y: c.centre.y, elevationMm: c.elevationMm },
      rotationDeg: c.rotationDeg,
      dimensionsMm: { w: item.widthMm, d: item.depthMm, h: item.heightMm },
      locked: false,
    };
    const walkwayMm = piece.walkwayMm ?? 0;
    const placed: Placed = {
      item: sceneItem,
      f,
      pieceId: piece.id,
      tags: piece.tags ?? [],
      walkwayMm,
      ancestors,
      floorCovering: isFlat(c.elevationMm, item.heightMm),
      wall: c.wall,
    };
    this.placed.push(placed);
    if (walkwayMm > 0) {
      this.zones.push({
        f: walkwayFootprint(f, c.rotationDeg, walkwayMm),
        bottom: 0,
        top: WIZARD_CLEARANCES.walkwayTopMm,
        ownerId: sceneItem.id,
      });
    }
    return placed;
  }
}

function isFlat(elevationMm: number, heightMm: number): boolean {
  return elevationMm === 0 && heightMm <= FLOOR_COVERING_MAX_HEIGHT_MM;
}

/** A candidate with its centre and turn rounded to whole millimetres and degrees, as they are stored. */
function candidate(
  centre: Point,
  rotationDeg: number,
  elevationMm: number,
  score: number,
  wall: WallSpot | null,
) {
  return {
    centre: { x: round(centre.x), y: round(centre.y) },
    rotationDeg: normaliseDegrees(round(rotationDeg)),
    elevationMm: round(elevationMm),
    score,
    wall,
  };
}

function runAttempt(input: FurnishInput, pieces: readonly WizardPiece[], attempt: number): Attempt {
  const random = seededRandom(input.seed);
  const layout = new Layout(roomFacts(input.geometry));
  const result: Attempt = { placed: layout.placed, leftOut: [], anchorChoices: 1 };
  pieces.forEach((piece, index) => {
    const of = 'of' in piece.place ? piece.place.of : null;
    const targets = of ? layout.placed.filter((p) => p.pieceId === of || p.tags.includes(of)) : [];
    if (of && targets.length === 0) {
      return; // What it goes with was left out, and is named already.
    }
    const keys = [...shuffled(piece.items, random), ...(piece.fallback ?? [])];
    for (const key of keys) {
      const item = input.catalogue(SEED_ITEMS[key].id);
      if (!item) {
        continue;
      }
      const placed = placePiece(layout, piece, item, targets, random, index === 0 ? attempt : null, result);
      if (placed > 0) {
        return;
      }
    }
    result.leftOut.push(piece.name);
  });
  return result;
}

/** Places up to `count` of the piece; returns how many went in. */
function placePiece(
  layout: Layout,
  piece: WizardPiece,
  item: WizardCatalogueItem,
  targets: readonly Placed[],
  random: Random,
  anchorAttempt: number | null,
  result: Attempt,
): number {
  const slots = slotsFor(layout, piece.place, item, targets, random);
  const walkway = piece.walkwayMm ?? 0;
  const count = piece.count ?? 1;
  let placed = 0;
  for (const slot of slots) {
    if (placed >= count) {
      break;
    }
    const pool = equallyGood(slot.candidates, (c) => layout.fits(c, item, walkway, slot.ancestors));
    if (pool.chosen.length === 0) {
      continue;
    }
    let pick: { c: Candidate; f: Footprint };
    if (anchorAttempt === null) {
      pick = pool.chosen[Math.floor(random() * pool.chosen.length)];
    } else {
      // The anchor: the seeded choice first, then the other equally good spots, then the rest by score.
      const first = Math.floor(random() * pool.chosen.length);
      const order = [
        pool.chosen[first],
        ...pool.chosen.filter((_, i) => i !== first),
        ...allValid(slot.candidates, (c) => layout.fits(c, item, walkway, slot.ancestors)).filter(
          (v) => !pool.chosen.some((p) => p.c === v.c),
        ),
      ];
      result.anchorChoices = order.length;
      pick = order[Math.min(anchorAttempt, order.length - 1)];
    }
    layout.place(pick.c, pick.f, item, piece, slot.ancestors);
    placed++;
  }
  return placed;
}

/** The valid candidates scoring within {@link EQUALLY_GOOD} of the best valid one, best first. */
function equallyGood(
  candidates: readonly Candidate[],
  fits: (c: Candidate) => Footprint | null,
): { chosen: { c: Candidate; f: Footprint }[] } {
  const sorted = [...candidates].sort((a, b) => b.score - a.score);
  const chosen: { c: Candidate; f: Footprint }[] = [];
  let best: number | null = null;
  for (const c of sorted) {
    if (best !== null && c.score < best - EQUALLY_GOOD) {
      break;
    }
    const f = fits(c);
    if (f) {
      best ??= c.score;
      chosen.push({ c, f });
    }
  }
  return { chosen };
}

function allValid(candidates: readonly Candidate[], fits: (c: Candidate) => Footprint | null) {
  return [...candidates]
    .sort((a, b) => b.score - a.score)
    .flatMap((c) => {
      const f = fits(c);
      return f ? [{ c, f }] : [];
    });
}

function slotsFor(
  layout: Layout,
  place: PiecePlacement,
  item: WizardCatalogueItem,
  targets: readonly Placed[],
  random: Random,
): Slot[] {
  const room = layout.room;
  const target = targets[0];
  const family = (t: Placed) => [t.item.id, ...t.ancestors];
  switch (place.kind) {
    case 'wall':
      return [
        {
          candidates: room.frames.flatMap((f) => wallCandidates(layout, f, item, place.prefer)),
          ancestors: [],
        },
      ];
    case 'facing': {
      const back = target.f.v;
      const centre = target.f.centre;
      const walls = room.frames.filter((f) => f.nx * back.x + f.ny * back.y < -0.9);
      return [
        {
          candidates: walls.flatMap((f) =>
            wallCandidates(layout, f, item, [], (c) => {
              const t = (c.x - centre.x) * f.ux + (c.y - centre.y) * f.uy;
              return 1 - Math.abs(t) / f.length;
            }),
          ),
          ancestors: [],
        },
      ];
    }
    case 'beside':
      return shuffled([-1, 1], random).map((side) => ({
        candidates: [
          candidate(
            add(
              add(target.f.centre, target.f.u, side * (target.f.halfW + place.gapMm + item.widthMm / 2)),
              target.f.v,
              target.f.halfD - item.depthMm / 2,
            ),
            target.item.rotationDeg,
            item.elevationMm,
            0,
            null,
          ),
        ],
        ancestors: family(target),
      }));
    case 'front':
      return [
        {
          candidates: [
            candidate(
              add(target.f.centre, target.f.v, -(target.f.halfD + place.gapMm + item.depthMm / 2)),
              target.item.rotationDeg,
              item.elevationMm,
              0,
              null,
            ),
          ],
          ancestors: family(target),
        },
      ];
    case 'flank':
      return shuffled([-1, 1], random).map((side) => ({
        candidates: [
          candidate(
            add(target.f.centre, target.f.u, side * (target.f.halfW + place.gapMm + item.depthMm / 2)),
            target.item.rotationDeg - side * 90,
            item.elevationMm,
            0,
            null,
          ),
        ],
        ancestors: family(target),
      }));
    case 'around':
      return aroundSlots(target, item, place.gapMm, place.sides).map((c) => ({
        candidates: [c],
        ancestors: family(target),
      }));
    case 'under':
      return [
        {
          candidates: [
            candidate(
              add(target.f.centre, target.f.v, -place.towardsFrontMm),
              target.item.rotationDeg,
              0,
              0,
              null,
            ),
          ],
          ancestors: family(target),
        },
      ];
    case 'on':
      return targets
        .filter((t) => item.widthMm <= t.f.halfW * 2 && item.depthMm <= t.f.halfD * 2)
        .map((t) => ({
          candidates: [
            candidate(
              add(t.f.centre, t.f.v, Math.max(0, t.f.halfD - item.depthMm / 2 - 20)),
              t.item.rotationDeg,
              t.item.position.elevationMm + t.item.dimensionsMm.h,
              0,
              null,
            ),
          ],
          ancestors: family(t),
        }));
    case 'above':
      return targets
        .filter((t) => item.elevationMm >= t.item.position.elevationMm + t.item.dimensionsMm.h)
        .map((t) => ({
          candidates: [
            candidate(
              add(t.f.centre, t.f.v, t.f.halfD - item.depthMm / 2),
              t.item.rotationDeg,
              item.elevationMm,
              0,
              null,
            ),
          ],
          ancestors: family(t),
        }));
    case 'next':
      return [
        { candidates: nextCandidates(layout, targets[targets.length - 1], item, place.gapMm), ancestors: [] },
      ];
    case 'centre':
      return [{ candidates: centreCandidates(room, item), ancestors: [] }];
    case 'door':
      return [{ candidates: doorCandidates(room, item), ancestors: [] }];
  }
}

/** Positions along one wall: its ends, its middle, and snug against whatever is already on it. */
function wallCandidates(
  layout: Layout,
  frame: WallFrame,
  item: WizardCatalogueItem,
  prefer: readonly WallPreference[],
  extra?: (centre: Point) => number,
): Candidate[] {
  const gap = WIZARD_CLEARANCES.wallGapMm;
  const length = frame.length;
  const w = item.widthMm;
  const d = item.depthMm;
  const lo = gap;
  const hi = length - w - gap;
  if (hi < lo) {
    return [];
  }
  const room = layout.room;
  const u = along(frame);
  const into = inward(frame);
  const starts = new Set<number>([lo, hi, (length - w) / 2]);
  const blocked: [number, number][] = room.geometry.openings
    .filter((o) => o.wallId === frame.wall.id)
    .map((o) => [o.offsetMm, o.offsetMm + o.widthMm]);
  for (const p of layout.placed) {
    const corners = [
      add(add(p.f.centre, p.f.u, -p.f.halfW), p.f.v, -p.f.halfD),
      add(add(p.f.centre, p.f.u, p.f.halfW), p.f.v, -p.f.halfD),
      add(add(p.f.centre, p.f.u, p.f.halfW), p.f.v, p.f.halfD),
      add(add(p.f.centre, p.f.u, -p.f.halfW), p.f.v, p.f.halfD),
    ];
    const ts = corners.map((c) => (c.x - frame.from.x) * u.x + (c.y - frame.from.y) * u.y);
    const ds = corners.map((c) => (c.x - frame.from.x) * into.x + (c.y - frame.from.y) * into.y);
    if (Math.min(...ds) < d + 300) {
      blocked.push([Math.min(...ts), Math.max(...ts)]);
    }
  }
  for (const [b, e] of blocked) {
    starts.add(e + gap);
    starts.add(b - w - gap);
  }
  const rotation = backTo(frame.nx, frame.ny);
  const out: Candidate[] = [];
  for (const raw of starts) {
    const s = Math.round(raw);
    if (s < lo || s > hi) {
      continue;
    }
    const centre = add(add(frame.from, u, s + w / 2), into, gap + d / 2);
    let score = 0;
    for (const p of prefer) {
      score += preferenceScore(p, room, frame, s, w, centre);
    }
    if (extra) {
      score += extra(centre);
    }
    const spot: WallSpot = { id: frame.wall.id, s0: s, s1: s + w, dir: s + w / 2 < length / 2 ? 1 : -1 };
    const c = candidate(centre, rotation, item.elevationMm, score, spot);
    out.push(layout.byWindow(c, item) ? { ...c, score: c.score - 0.5 } : c);
  }
  return out;
}

function preferenceScore(
  preference: WallPreference,
  room: Room,
  frame: WallFrame,
  s: number,
  w: number,
  centre: Point,
): number {
  const gap = WIZARD_CLEARANCES.wallGapMm;
  const nearestDoor = () =>
    room.doorCentres.length === 0
      ? room.diagonal / 2
      : Math.min(...room.doorCentres.map((d) => Math.hypot(d.x - centre.x, d.y - centre.y)));
  switch (preference) {
    case 'centred':
      return 1 - Math.abs(s + w / 2 - frame.length / 2) / (frame.length / 2);
    case 'corner':
      return s <= gap + 1 || s >= frame.length - w - gap - 1 ? 1 : 0;
    case 'longWall':
      return (0.5 * frame.length) / room.longestWall;
    case 'awayFromDoor':
      return nearestDoor() / room.diagonal;
    case 'nearDoor':
      return 1 - nearestDoor() / room.diagonal;
  }
}

/** Along the wall of the last item of a run, carrying on away from its corner, first free spot first. */
function nextCandidates(
  layout: Layout,
  previous: Placed,
  item: WizardCatalogueItem,
  gapMm: number,
): Candidate[] {
  const spot = previous.wall;
  const frame = spot ? layout.room.frames.find((f) => f.wall.id === spot.id) : undefined;
  if (!spot || !frame) {
    return [];
  }
  const gap = WIZARD_CLEARANCES.wallGapMm;
  const w = item.widthMm;
  const out: Candidate[] = [];
  const rotation = backTo(frame.nx, frame.ny);
  for (let step = 0; ; step++) {
    const s =
      spot.dir === 1 ? spot.s1 + gapMm + step * SLIDE_STEP_MM : spot.s0 - gapMm - w - step * SLIDE_STEP_MM;
    if (s < gap || s + w > frame.length - gap) {
      break;
    }
    const centre = add(add(frame.from, along(frame), s + w / 2), inward(frame), gap + item.depthMm / 2);
    out.push(
      candidate(centre, rotation, item.elevationMm, -step, { id: spot.id, s0: s, s1: s + w, dir: spot.dir }),
    );
  }
  return out;
}

/** Grid points nearest the middle of the room first, lined up with its longest wall. */
function centreCandidates(room: Room, item: WizardCatalogueItem): Candidate[] {
  const longest = room.frames.reduce((a, b) => (b.length > a.length ? b : a));
  let rotation = Math.atan2(longest.uy, longest.ux) / RAD;
  rotation = ((rotation % 180) + 180) % 180;
  if (rotation > 90) {
    rotation -= 180;
  }
  const middle = roomCentre(room.geometry);
  const rings = CENTRE_SEARCH_MM / CENTRE_STEP_MM;
  const out: Candidate[] = [];
  for (let i = -rings; i <= rings; i++) {
    for (let j = -rings; j <= rings; j++) {
      const dx = i * CENTRE_STEP_MM;
      const dy = j * CENTRE_STEP_MM;
      const centre = { x: middle.x + dx, y: middle.y + dy };
      out.push(candidate(centre, rotation, item.elevationMm, -Math.hypot(dx, dy) / CENTRE_STEP_MM, null));
    }
  }
  return out;
}

/** Just inside each door, across it. */
function doorCandidates(room: Room, item: WizardCatalogueItem): Candidate[] {
  return room.geometry.openings
    .filter((o) => o.type === 'door')
    .flatMap((o) => {
      const frame = room.frames.find((f) => f.wall.id === o.wallId);
      if (!frame) {
        return [];
      }
      const mid = add(frame.from, along(frame), o.offsetMm + o.widthMm / 2);
      const centre = add(mid, inward(frame), WIZARD_CLEARANCES.wallGapMm + 40 + item.depthMm / 2);
      return [candidate(centre, backTo(frame.nx, frame.ny), item.elevationMm, 0, null)];
    });
}

/** Chair spots round a table, facing it: both long sides (all four for a square or round table), or the ends. */
function aroundSlots(
  table: Placed,
  chair: WizardCatalogueItem,
  gapMm: number,
  sides: 'long' | 'ends',
): Candidate[] {
  const f = table.f;
  const r = table.item.rotationDeg;
  const square = Math.abs(f.halfW - f.halfD) < 50;
  const out: Candidate[] = [];
  const reach = (half: number) => half + gapMm + chair.depthMm / 2;
  if (sides === 'long') {
    const perSide = Math.max(1, Math.min(3, Math.floor((f.halfW * 2) / (chair.widthMm + 250))));
    for (let i = 0; i < perSide; i++) {
      const x = -f.halfW + ((i + 0.5) * f.halfW * 2) / perSide;
      const base = add(f.centre, f.u, x);
      out.push(candidate(add(base, f.v, -reach(f.halfD)), r + 180, chair.elevationMm, 0, null));
      out.push(candidate(add(base, f.v, reach(f.halfD)), r, chair.elevationMm, 0, null));
    }
  }
  if (sides === 'ends' || (square && sides === 'long')) {
    out.push(candidate(add(f.centre, f.u, reach(f.halfW)), r - 90, chair.elevationMm, 0, null));
    out.push(candidate(add(f.centre, f.u, -reach(f.halfW)), r + 90, chair.elevationMm, 0, null));
  }
  return out;
}
