import type { SceneDocument } from '@spacecraft/shared/models';
import { type Point, pointInPolygon } from '../geometry/math';
import { buildGeometry } from '../geometry/shapes';
import { addHouseFloor, addRoom, type HouseDocument, newRoomKey, nextLayoutId, putStair } from './document';
import { maxCeilingFor } from './floors';
import { type Bounds, boundsOf, placedPolygon } from './place';
import { DEFAULT_STAIR, itemsOnStairs, stairPlan, stairProblem, stepRule, stepRuleProblem } from './stairs';
import { type HouseFloor, type HouseRoom, type HouseStair, STAIR_TYPES, type StairType } from './types';

/**
 * Putting a stair in the house (PLAN sections 20.5 and 27, ADR-162 and ADR-167): which floor a new one starts on, and
 * the spot and turn where it fits. A stair stands in the room it was asked for; when nothing is above it there, a
 * landing is added for it to arrive in, with its floor if need be. A moved, turned or changed stair goes to the
 * nearest place that takes it.
 */

export interface StairWish {
  readonly type: StairType;
  /** The floor being edited. */
  readonly level: number;
  /** The selected room: the stair stands in it, or arrives in it when it is on the floor above. */
  readonly preferRoomId?: string | null;
}

export type StairAnswer =
  | {
      readonly kind: 'added';
      readonly doc: HouseDocument;
      readonly stair: HouseStair;
      readonly room: HouseRoom;
      /** The room added above for it to arrive in, or null when there was one. */
      readonly landing: HouseRoom | null;
    }
  | {
      readonly kind: 'missing';
      readonly level: number;
      /** `no-room`: nothing to stand in on the stair's floor. */
      readonly why: 'no-room' | 'does-not-fit' | 'other';
      /** The rule that refused it, when it is none of the usual reasons. */
      readonly reason: string | null;
      /** Another type of stair that would go in. */
      readonly offer: StairType | null;
    };

/** A changed stair in its place, or why there is none for it. */
export type StairPlacement =
  | {
      readonly ok: true;
      readonly doc: HouseDocument;
      readonly stair: HouseStair;
      readonly landing: HouseRoom | null;
    }
  | { readonly ok: false; readonly reason: string };

/** How far a dropped stair slides to a room that is already above before a landing is added for it instead. */
const SLIDE_MM = 600;
/** A landing that can't cover the whole room below reaches this far round the opening, or else this little. */
const LANDING_MARGINS_MM = [1000, 600, 50] as const;

const roomsOn = (rooms: readonly HouseRoom[], level: number) => rooms.filter((r) => r.floorLevel === level);

/**
 * The floor a new stair starts on: the edited one, or the one below it when the edited floor has nothing above to
 * climb to (the top floor), or no room of its own to start in.
 */
export function stairStartLevel(
  floors: readonly HouseFloor[],
  rooms: readonly HouseRoom[],
  level: number,
): number {
  const has = (l: number) => floors.some((f) => f.level === l);
  return has(level - 1) && (!has(level + 1) || roomsOn(rooms, level).length === 0) ? level - 1 : level;
}

/** Centres to try along one axis: `near` (or the closest to it that fits), the middle, even steps and `extra`. */
function stops(min: number, max: number, near: number, extra: readonly number[]): number[] {
  if (max < min) return [];
  const steps = Math.min(12, Math.ceil((max - min) / 250));
  const even = Array.from({ length: steps + 1 }, (_, i) => min + ((max - min) * i) / Math.max(1, steps));
  const inside = extra.filter((v) => v >= min && v <= max);
  const closest = Math.min(max, Math.max(min, near));
  return [...new Set([closest, (min + max) / 2, ...even, ...inside].map(Math.round))];
}

const touches = (a: Bounds, b: Bounds) =>
  a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY;

const middleOf = (b: Bounds): Point => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * Where `stair`, as it is turned, may stand in `room`, nearest `near` first. `above`: the rooms it may arrive in, or
 * null to leave the floor above out of it. Only the bounds are checked here; {@link stairProblem} decides.
 */
function spotsIn(
  room: HouseRoom,
  stair: HouseStair,
  heightMm: number,
  above: readonly HouseRoom[] | null,
  near: Point,
): HouseStair[] {
  const b = boundsOf(placedPolygon(room));
  const over = above?.map((r) => boundsOf(placedPolygon(r))).filter((a) => touches(a, b)) ?? [];
  if (above && over.length === 0) return [];
  const plan = stairPlan({ ...stair, x: 0, y: 0 }, heightMm);
  const foot = boundsOf(plan.footprint);
  const hole = boundsOf(plan.hole);
  // Against the walls of the rooms above too, where the opening may only just fit.
  const xs = stops(
    b.minX - foot.minX,
    b.maxX - foot.maxX,
    near.x,
    over.flatMap((a) => [a.minX - hole.minX, a.maxX - hole.maxX]),
  );
  const ys = stops(
    b.minY - foot.minY,
    b.maxY - foot.maxY,
    near.y,
    over.flatMap((a) => [a.minY - hole.minY, a.maxY - hole.maxY]),
  );
  return xs
    .flatMap((x) => ys.map((y) => ({ ...stair, x, y })))
    .filter(
      ({ x, y }) =>
        !above ||
        over.some(
          (a) =>
            x + hole.minX >= a.minX - 1 &&
            x + hole.maxX <= a.maxX + 1 &&
            y + hole.minY >= a.minY - 1 &&
            y + hole.maxY <= a.maxY + 1,
        ),
    )
    .sort((p, q) => distance(p, near) - distance(q, near));
}

/** The nearest spot to `near` in `room` that takes the stair, keeping its turn. */
function nearestSpot(
  doc: HouseDocument,
  stair: HouseStair,
  room: HouseRoom,
  near: Point,
  ignoreAbove: boolean,
): HouseStair | null {
  const { floors, stairs } = doc.layout;
  const floor = floors.find((f) => f.level === stair.level);
  if (!floor) return null;
  const above = ignoreAbove ? null : roomsOn(doc.rooms, stair.level + 1);
  return (
    spotsIn(room, stair, floor.heightMm, above, near).find(
      (s) => !stairProblem(s, floors, doc.rooms, stairs, { ignoreAbove }),
    ) ?? null
  );
}

interface SpotSearch {
  readonly type: StairType;
  readonly level: number;
  /** The rooms to try, in order. */
  readonly rooms: readonly HouseRoom[];
  /** The rooms it may arrive in, or null to leave the floor above out of it. */
  readonly above: readonly HouseRoom[] | null;
}

/**
 * Where a new stair fits, nearest the middle of the first room that can take it, in any quarter turn; a spot clear of
 * furniture on both floors comes first. Null when no room can.
 */
function findStairSpot(
  doc: HouseDocument,
  search: SpotSearch,
): { readonly stair: HouseStair; readonly room: HouseRoom } | null {
  const { type, level, above } = search;
  const { floors, stairs } = doc.layout;
  const floor = floors.find((f) => f.level === level);
  if (!floor || stepRuleProblem(stepRule(floor.heightMm))) return null;
  const id = nextLayoutId(doc.layout, 's');
  // Only an L looks different mirrored once every quarter turn is tried.
  const turns = type === 'l' ? (['right', 'left'] as const) : ([DEFAULT_STAIR.turn] as const);
  const ignoreAbove = above === null;
  const isClear = (stair: HouseStair) =>
    doc.rooms
      .filter((r) => r.floorLevel === level || r.floorLevel === level + 1)
      .every((r) => !doc.scenes[r.id] || !itemsOnStairs(r, doc.scenes[r.id], floors, [stair]).length);

  for (const room of search.rooms) {
    const middle = middleOf(boundsOf(placedPolygon(room)));
    const spots = turns
      .flatMap((turn) => [0, 90, 180, 270].map((rotationDeg) => ({ turn, rotationDeg })))
      .flatMap((pose) =>
        spotsIn(
          room,
          { ...DEFAULT_STAIR, ...pose, id, level, type, x: 0, y: 0 },
          floor.heightMm,
          above,
          middle,
        ),
      )
      .sort((p, q) => distance(p, middle) - distance(q, middle));
    let first: HouseStair | null = null;
    for (const stair of spots) {
      if (stairProblem(stair, floors, doc.rooms, stairs, { ignoreAbove })) continue;
      if (isClear(stair)) return { stair, room };
      first ??= stair;
    }
    if (first) return { stair: first, room };
  }
  return null;
}

/** A name for the room a stair arrives in that no room has yet. */
function landingName(rooms: readonly HouseRoom[]): string {
  const taken = new Set(rooms.map((r) => r.name));
  let n = 1;
  while (taken.has(n === 1 ? 'Landing' : `Landing ${n}`)) n++;
  return n === 1 ? 'Landing' : `Landing ${n}`;
}

/**
 * The house with `stair` in it and a new room above for it to arrive in, on the floor above (added if there is none):
 * as big as `room` below where that is free, or else just round the opening. Null when neither can be.
 */
function withLanding(
  doc: HouseDocument,
  room: HouseRoom,
  stair: HouseStair,
  scene: SceneDocument,
): { readonly doc: HouseDocument; readonly landing: HouseRoom } | null {
  let base = doc;
  const level = stair.level + 1;
  if (!base.layout.floors.some((f) => f.level === level)) {
    const floored = addHouseFloor(base, 'above');
    if (!floored.ok) return null;
    base = floored.doc;
  }
  const floor = base.layout.floors.find((f) => f.level === level);
  const own = base.layout.floors.find((f) => f.level === stair.level);
  if (!floor || !own) return null;
  const ceilingHeightMm = Math.min(room.geometry.ceilingHeightMm, maxCeilingFor(floor));
  const shell = { id: newRoomKey(base), name: landingName(base.rooms), floorLevel: level };
  const below = boundsOf(placedPolygon(room));
  const hole = boundsOf(stairPlan(stair, own.heightMm).hole);
  const candidates: HouseRoom[] = [
    {
      ...room,
      ...shell,
      geometry: { ...room.geometry, openings: [], interiorWalls: undefined, ceilingHeightMm },
    },
    ...LANDING_MARGINS_MM.map((margin): HouseRoom => {
      const minX = Math.floor(Math.max(Math.min(below.minX, hole.minX), hole.minX - margin));
      const maxX = Math.ceil(Math.min(Math.max(below.maxX, hole.maxX), hole.maxX + margin));
      const minY = Math.floor(Math.max(Math.min(below.minY, hole.minY), hole.minY - margin));
      const maxY = Math.ceil(Math.min(Math.max(below.maxY, hole.maxY), hole.maxY + margin));
      return {
        ...shell,
        x: minX,
        y: minY,
        rotationDeg: 0,
        geometry: buildGeometry(
          { kind: 'rectangle', widthMm: maxX - minX, depthMm: maxY - minY },
          ceilingHeightMm,
          [],
        ),
      };
    }),
  ];
  for (const landing of candidates) {
    const roomed = addRoom(base, landing, scene);
    const edit = roomed.ok ? putStair(roomed.doc, stair) : roomed;
    if (edit.ok) return { doc: edit.doc, landing };
  }
  return null;
}

/**
 * The stair, added where it fits: in (or up to) the selected room first, then any room with one above it, then any
 * room, with a landing. `scene` is the landing's. One edit, whatever it adds.
 */
export function addStairToHouse(doc: HouseDocument, wish: StairWish, scene: SceneDocument): StairAnswer {
  const { floors } = doc.layout;
  const level = stairStartLevel(floors, doc.rooms, wish.level);
  const below = roomsOn(doc.rooms, level);
  const above = roomsOn(doc.rooms, level + 1);
  const missing = (
    why: Extract<StairAnswer, { kind: 'missing' }>['why'],
    offer: StairType | null = null,
    reason: string | null = null,
  ): StairAnswer => ({ kind: 'missing', level, why, offer, reason });

  const floor = floors.find((f) => f.level === level);
  const steps = floor ? stepRuleProblem(stepRule(floor.heightMm)) : null;
  if (steps) return missing('other', null, steps);
  if (below.length === 0) return missing('no-room');

  const stand = below.filter((r) => r.id === wish.preferRoomId);
  const arrive = above.filter((r) => r.id === wish.preferRoomId);

  const attempt = (type: StairType): StairAnswer | null => {
    const under = (rooms: readonly HouseRoom[], over: readonly HouseRoom[]): StairAnswer | null => {
      const spot =
        rooms.length && over.length ? findStairSpot(doc, { type, level, rooms, above: over }) : null;
      const edit = spot && putStair(doc, spot.stair);
      return spot && edit?.ok
        ? { kind: 'added', doc: edit.doc, stair: spot.stair, room: spot.room, landing: null }
        : null;
    };
    const landed = (rooms: readonly HouseRoom[]): StairAnswer | null => {
      for (const room of rooms) {
        const spot = findStairSpot(doc, { type, level, rooms: [room], above: null });
        const made = spot && withLanding(doc, room, spot.stair, scene);
        if (spot && made) return { kind: 'added', stair: spot.stair, room, ...made };
      }
      return null;
    };
    return (
      under(below, arrive) ?? under(stand, above) ?? landed(stand) ?? under(below, above) ?? landed(below)
    );
  };

  const answer = attempt(wish.type);
  if (answer) return answer;
  return missing('does-not-fit', STAIR_TYPES.find((t) => t !== wish.type && attempt(t)) ?? null);
}

/** The room a stair standing at `at` is meant for: the one round that point, or else the nearest. */
function roomAt(rooms: readonly HouseRoom[], at: Point): HouseRoom | null {
  const inside = rooms.find((r) => pointInPolygon(at, placedPolygon(r)));
  if (inside) return inside;
  const away = (r: HouseRoom) => {
    const b = boundsOf(placedPolygon(r));
    return Math.hypot(Math.max(b.minX - at.x, 0, at.x - b.maxX), Math.max(b.minY - at.y, 0, at.y - b.maxY));
  };
  return [...rooms].sort((p, q) => away(p) - away(q))[0] ?? null;
}

/**
 * Puts a stair that was moved or changed where it was asked for, or in the nearest place in the same room that takes
 * it. With nothing above there, a landing is added (`scene` is its contents).
 */
export function placeStair(doc: HouseDocument, stair: HouseStair, scene: SceneDocument): StairPlacement {
  const exact = putStair(doc, stair);
  if (exact.ok) return { ok: true, doc: exact.doc, stair, landing: null };
  const { stairs } = doc.layout;
  const others: HouseDocument = {
    ...doc,
    layout: { ...doc.layout, stairs: stairs.filter((s) => s.id !== stair.id) },
  };
  const at = { x: stair.x, y: stair.y };
  const room = roomAt(roomsOn(doc.rooms, stair.level), at);
  if (!room) return { ok: false, reason: exact.reason };
  const roofed = nearestSpot(others, stair, room, at, false);
  const free = nearestSpot(others, stair, room, at, true);

  const settled = (spot: HouseStair): StairPlacement | null => {
    const edit = putStair(doc, spot);
    return edit.ok ? { ok: true, doc: edit.doc, stair: spot, landing: null } : null;
  };
  if (roofed && (!free || distance(roofed, at) <= distance(free, at) + SLIDE_MM)) {
    const there = settled(roofed);
    if (there) return there;
  }
  const made = free && withLanding(doc, room, free, scene);
  if (free && made) return { ok: true, stair: free, ...made };
  return (roofed && settled(roofed)) || { ok: false, reason: exact.reason };
}

/** The stair turned a quarter (`by` 1 or -1), or on to the next turn that fits where it stands. */
export function turnStair(
  doc: HouseDocument,
  stair: HouseStair,
  by: 1 | -1,
  scene: SceneDocument,
): StairPlacement {
  for (let quarter = 1; quarter < 4; quarter++) {
    const rotationDeg = (((stair.rotationDeg + by * quarter * 90) % 360) + 360) % 360;
    const placed = placeStair(doc, { ...stair, rotationDeg }, scene);
    if (placed.ok) return placed;
  }
  return { ok: false, reason: 'There is no space to turn the stair in this room.' };
}
