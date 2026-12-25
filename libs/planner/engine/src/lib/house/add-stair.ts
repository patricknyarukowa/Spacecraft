import type { SceneDocument } from '@spacecraft/shared/models';
import { addHouseFloor, addRoom, type HouseDocument, newRoomKey, nextLayoutId, putStair } from './document';
import { maxCeilingFor } from './floors';
import { type Bounds, boundsOf, placedPolygon } from './place';
import { DEFAULT_STAIR, itemsOnStairs, stairPlan, stairProblem, stepRule, stepRuleProblem } from './stairs';
import { type HouseFloor, type HouseRoom, type HouseStair, STAIR_TYPES, type StairType } from './types';

/**
 * Adding a stair by pressing its tile (PLAN section 20.5): which floor it starts on, and the room, spot and turn where
 * it fits. When it can't be added as the house is, the answer says what is missing and, where one more step would do
 * it, what that step is.
 */

export interface StairWish {
  readonly type: StairType;
  /** The floor being edited. */
  readonly level: number;
  /** Tried before the others, for example the selected room. */
  readonly preferRoomId?: string | null;
}

/** What would make the stair possible: a room above (and its floor, if there is none), or another type of stair. */
export interface StairOffer {
  readonly type: StairType;
  readonly roomAbove: boolean;
  readonly floorAbove: boolean;
}

export type StairAnswer =
  | {
      readonly kind: 'added';
      readonly doc: HouseDocument;
      readonly stair: HouseStair;
      readonly room: HouseRoom;
    }
  | {
      readonly kind: 'missing';
      readonly level: number;
      /** `no-room`: nothing to stand in on the stair's floor. `no-room-above`: nowhere to arrive. */
      readonly why: 'no-room' | 'no-floor-above' | 'no-room-above' | 'does-not-fit' | 'other';
      /** The rule that refused it, when it is none of the usual reasons. */
      readonly reason: string | null;
      readonly offer: StairOffer | null;
    };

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

/** Centres to try along one axis, the middle first when sorted by distance. */
function stops(min: number, max: number, extra: readonly number[]): number[] {
  if (max < min) return [];
  const steps = Math.min(12, Math.ceil((max - min) / 250));
  const even = Array.from({ length: steps + 1 }, (_, i) => min + ((max - min) * i) / Math.max(1, steps));
  const inside = extra.filter((v) => v >= min && v <= max);
  return [...new Set([(min + max) / 2, ...even, ...inside].map(Math.round))];
}

const touches = (a: Bounds, b: Bounds) =>
  a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY;

/**
 * Where a stair of `type` fits from `level` up, nearest the middle of the first room that can take it; a spot clear of
 * furniture on both floors comes first. Null when no room can.
 */
export function findStairSpot(
  doc: HouseDocument,
  type: StairType,
  level: number,
  preferRoomId: string | null = null,
): { readonly stair: HouseStair; readonly room: HouseRoom } | null {
  const { floors, stairs } = doc.layout;
  const floor = floors.find((f) => f.level === level);
  if (!floor || stepRuleProblem(stepRule(floor.heightMm))) return null;
  const above = roomsOn(doc.rooms, level + 1).map((r) => boundsOf(placedPolygon(r)));
  const below = roomsOn(doc.rooms, level);
  const rooms = [
    ...below.filter((r) => r.id === preferRoomId),
    ...below.filter((r) => r.id !== preferRoomId),
  ];
  const id = nextLayoutId(doc.layout, 's');
  // Only an L looks different mirrored once every quarter turn is tried.
  const turns = type === 'l' ? (['right', 'left'] as const) : ([DEFAULT_STAIR.turn] as const);
  const isClear = (stair: HouseStair) =>
    doc.rooms
      .filter((r) => r.floorLevel === level || r.floorLevel === level + 1)
      .every((r) => !doc.scenes[r.id] || !itemsOnStairs(r, doc.scenes[r.id], floors, [stair]).length);

  for (const room of rooms) {
    const b = boundsOf(placedPolygon(room));
    const over = above.filter((a) => touches(a, b));
    if (over.length === 0) continue;
    const middle = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
    const spots = turns
      .flatMap((turn) => [0, 90, 180, 270].map((rotationDeg) => ({ turn, rotationDeg })))
      .flatMap((pose) => {
        const base: HouseStair = { ...DEFAULT_STAIR, ...pose, id, level, type, x: 0, y: 0 };
        const plan = stairPlan(base, floor.heightMm);
        const foot = boundsOf(plan.footprint);
        const hole = boundsOf(plan.hole);
        // Against the walls of the rooms above too, where the opening may only just fit.
        const xs = stops(
          b.minX - foot.minX,
          b.maxX - foot.maxX,
          over.flatMap((a) => [a.minX - hole.minX, a.maxX - hole.maxX]),
        );
        const ys = stops(
          b.minY - foot.minY,
          b.maxY - foot.maxY,
          over.flatMap((a) => [a.minY - hole.minY, a.maxY - hole.maxY]),
        );
        return xs.flatMap((x) =>
          ys
            .filter((y) =>
              over.some(
                (a) =>
                  x + hole.minX >= a.minX - 1 &&
                  x + hole.maxX <= a.maxX + 1 &&
                  y + hole.minY >= a.minY - 1 &&
                  y + hole.maxY <= a.maxY + 1,
              ),
            )
            .map((y) => ({ ...base, x, y })),
        );
      })
      .map((stair) => ({ stair, far: Math.hypot(stair.x - middle.x, stair.y - middle.y) }))
      .sort((p, q) => p.far - q.far);
    let first: HouseStair | null = null;
    for (const { stair } of spots) {
      if (stairProblem(stair, floors, doc.rooms, stairs)) continue;
      if (isClear(stair)) return { stair, room };
      first ??= stair;
    }
    if (first) return { stair: first, room };
  }
  return null;
}

/** The house with a plain copy of `room` over it, on the floor above (added if there is none); null if it can't be. */
function withRoomAbove(
  doc: HouseDocument,
  room: HouseRoom,
  name: string,
  scene: SceneDocument,
): HouseDocument | null {
  let next = doc;
  const level = room.floorLevel + 1;
  if (!next.layout.floors.some((f) => f.level === level)) {
    const floored = addHouseFloor(next, 'above');
    if (!floored.ok) return null;
    next = floored.doc;
  }
  const floor = next.layout.floors.find((f) => f.level === level);
  if (!floor) return null;
  const copy: HouseRoom = {
    ...room,
    id: newRoomKey(next),
    name,
    floorLevel: level,
    geometry: {
      ...room.geometry,
      openings: [],
      interiorWalls: undefined,
      ceilingHeightMm: Math.min(room.geometry.ceilingHeightMm, maxCeilingFor(floor)),
    },
  };
  const edit = addRoom(next, copy, scene);
  return edit.ok ? edit.doc : null;
}

/** A name for the room a stair arrives in that no room has yet. */
function landingName(rooms: readonly HouseRoom[]): string {
  const taken = new Set(rooms.map((r) => r.name));
  let n = 1;
  while (taken.has(n === 1 ? 'Landing' : `Landing ${n}`)) n++;
  return n === 1 ? 'Landing' : `Landing ${n}`;
}

/**
 * The stair, added where it fits. With `roomAbove` (the new room's scene), a room is added over the stair's own for
 * it to arrive in, all in the one edit. Otherwise what is missing, with the offer that would do it.
 */
export function addStairToHouse(
  doc: HouseDocument,
  wish: StairWish,
  roomAbove: SceneDocument | null,
): StairAnswer {
  const { floors } = doc.layout;
  const level = stairStartLevel(floors, doc.rooms, wish.level);
  const prefer = wish.preferRoomId ?? null;
  const below = roomsOn(doc.rooms, level);
  const missing = (
    why: Extract<StairAnswer, { kind: 'missing' }>['why'],
    offer: StairOffer | null = null,
    reason: string | null = null,
  ): StairAnswer => ({ kind: 'missing', level, why, offer, reason });

  const put = (to: HouseDocument, spot: NonNullable<ReturnType<typeof findStairSpot>>): StairAnswer => {
    const edit = putStair(to, spot.stair);
    return edit.ok
      ? { kind: 'added', doc: edit.doc, stair: spot.stair, room: spot.room }
      : missing('other', null, edit.reason);
  };

  const floor = floors.find((f) => f.level === level);
  const steps = floor ? stepRuleProblem(stepRule(floor.heightMm)) : null;
  if (steps) return missing('other', null, steps);
  if (below.length === 0) return missing('no-room');

  const spot = findStairSpot(doc, wish.type, level, prefer);
  if (spot) return put(doc, spot);

  const ordered = [...below.filter((r) => r.id === prefer), ...below.filter((r) => r.id !== prefer)];
  const withAbove = (type: StairType, scene: SceneDocument): StairAnswer | null => {
    for (const room of ordered) {
      const next = withRoomAbove(doc, room, landingName(doc.rooms), scene);
      const found = next && findStairSpot(next, type, level, room.id);
      if (next && found) return put(next, found);
    }
    return null;
  };
  if (roomAbove) {
    const added = withAbove(wish.type, roomAbove);
    if (added) return added;
  }

  const floorAbove = !floors.some((f) => f.level === level + 1);
  const why = floorAbove
    ? 'no-floor-above'
    : roomsOn(doc.rooms, level + 1).length === 0
      ? 'no-room-above'
      : 'does-not-fit';
  const others = STAIR_TYPES.filter((t) => t !== wish.type);
  const other = others.find((type) => findStairSpot(doc, type, level, prefer));
  if (other) return missing(why, { type: other, roomAbove: false, floorAbove: false });
  // Trying it out needs a scene for the new room; its contents don't matter here.
  const trial = Object.values(doc.scenes)[0];
  const type = trial && [wish.type, ...others].find((t) => withAbove(t, { ...trial, items: [] }));
  return missing(why, type ? { type, roomAbove: true, floorAbove } : null);
}
