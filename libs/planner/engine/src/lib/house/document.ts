import type { RoomGeometry, SceneDocument, SceneItem, WallFinish } from '@spacecraft/shared/models';
import { removeOpening } from '../geometry/edit';
import { pointInPolygon } from '../geometry/math';
import { isOpenWall, openWall } from '../geometry/open-wall';
import { nextItemId, normaliseDegrees } from '../scene/edit';
import {
  boundsOf,
  offsetPolygon,
  overlappingRooms,
  placedPolygon,
  roomAt,
  rotatePoint,
  toRoom,
} from './place';
import {
  addGardenItem,
  type GardenKind,
  moveGardenItem,
  putGardenElement,
  removeGardenElement,
} from './garden';
import { emptyPlot, onPlot } from './plot';
import { addFloor, canRemoveFloor, ceilingProblems, ensureFloors } from './floors';
import { placeItemInHouse } from './items';
import { sharedStretches } from './join';
import { mergeRooms, type RoomMerge, roomToKeep } from './merge-rooms';
import { coverFloor } from './roofs';
import { stairProblem } from './stairs';
import { setWallFinish } from '../scene/edit';
import {
  type HouseGarden,
  type HouseGround,
  type HousePlot,
  OUTDOOR_LIMITS,
  type PlotPoint,
  HOUSE_LIMITS,
  type HouseFinishes,
  type HouseFloor,
  type HouseLayout,
  type HouseRoof,
  type HouseRoom,
  type HouseStair,
  type QuarterTurn,
  type RoofType,
} from './types';
import { validateGarden, validateHouseFinishes, validateHouseLayout } from './validate';

/**
 * The house editor's document (PLAN section 20.1, ADR-140): the structure every version shares, the open version's
 * scene for each room, and its outside finishes. One undo history covers it all (`History<HouseDocument>`), so adding
 * a room, moving furniture between rooms or painting a floor is one step. Every edit here is pure and either returns
 * the new document or the reason it was refused; nothing is half applied.
 */
export interface HouseDocument {
  readonly layout: HouseLayout;
  readonly rooms: readonly HouseRoom[];
  /** The open version's scene of each room, by room id. */
  readonly scenes: Readonly<Record<string, SceneDocument>>;
  readonly finishes: HouseFinishes;
  /** The open version's garden (ADR-149). */
  readonly garden: HouseGarden;
  /** Rooms that went into others, oldest first (ADR-165). A save sends those whose room it deletes; nothing stores them. */
  readonly merges?: readonly RoomMerge[];
}

/** The garden's place in item moves: an item there has this as its room id. */
export const GARDEN = 'garden';

export type HouseEdit =
  { readonly ok: true; readonly doc: HouseDocument } | { readonly ok: false; readonly reason: string };

const ok = (doc: HouseDocument): HouseEdit => ({ ok: true, doc });
const refuse = (reason: string): HouseEdit => ({ ok: false, reason });

/** Rooms made in the editor carry this prefix until the save gives them their ids. */
export const NEW_ROOM_PREFIX = 'new-';
export const isNewRoom = (id: string): boolean => id.startsWith(NEW_ROOM_PREFIX);

export function newRoomKey(doc: HouseDocument): string {
  let n = 1;
  while (doc.rooms.some((r) => r.id === `${NEW_ROOM_PREFIX}${n}`)) {
    n++;
  }
  return `${NEW_ROOM_PREFIX}${n}`;
}

/** A short id for a stair or roof that the layout doesn't use yet. */
export function nextLayoutId(layout: HouseLayout, prefix: 's' | 'r'): string {
  const used = new Set([...layout.stairs.map((s) => s.id), ...layout.roofs.map((r) => r.id)]);
  let n = 1;
  while (used.has(`${prefix}${n}`)) {
    n++;
  }
  return `${prefix}${n}`;
}

const overlapReason = (doc: HouseDocument, room: HouseRoom): string | null => {
  const hits = overlappingRooms(room, doc.rooms);
  if (hits.length === 0) {
    return null;
  }
  const names = hits.map((id) => doc.rooms.find((r) => r.id === id)?.name ?? 'another room');
  return `${room.name} would overlap ${names.join(', ')}.`;
};

function withRoom(doc: HouseDocument, room: HouseRoom): HouseDocument {
  return { ...doc, rooms: doc.rooms.map((r) => (r.id === room.id ? room : r)) };
}

/** Floors kept complete for the rooms, then checked: ceilings must fit their floors, stairs their rooms. */
function settle(doc: HouseDocument): HouseEdit {
  const floors = ensureFloors(doc.layout.floors, doc.rooms);
  const next: HouseDocument = { ...doc, layout: { ...doc.layout, floors } };
  const ceilings = ceilingProblems(floors, next.rooms);
  if (ceilings.length > 0) {
    return refuse(ceilings[0]);
  }
  for (const stair of next.layout.stairs) {
    const problem = stairProblem(stair, floors, next.rooms, next.layout.stairs);
    if (problem) {
      return refuse(`A stair can't stay where it is: ${problem}`);
    }
  }
  return ok(next);
}

// ---- Rooms ----

export function addRoom(doc: HouseDocument, room: HouseRoom, scene: SceneDocument): HouseEdit {
  if (doc.rooms.length >= HOUSE_LIMITS.maxRooms) {
    return refuse(`A house has at most ${HOUSE_LIMITS.maxRooms} rooms.`);
  }
  if (doc.rooms.some((r) => r.id === room.id)) {
    return refuse('That room is already in the house.');
  }
  const overlap = overlapReason(doc, room);
  if (overlap) {
    return refuse(overlap);
  }
  return settle({ ...doc, rooms: [...doc.rooms, room], scenes: { ...doc.scenes, [room.id]: scene } });
}

export function moveRoom(
  doc: HouseDocument,
  id: string,
  x: number,
  y: number,
  floorLevel?: number,
): HouseEdit {
  const room = doc.rooms.find((r) => r.id === id);
  if (!room) {
    return refuse('That room is not in the house.');
  }
  const moved: HouseRoom = {
    ...room,
    x: Math.round(x),
    y: Math.round(y),
    floorLevel: floorLevel ?? room.floorLevel,
  };
  const overlap = overlapReason(doc, moved);
  return overlap ? refuse(overlap) : settle(withRoom(doc, moved));
}

/** Turns the room a quarter turn anticlockwise (or `by`) about the centre of its outline; furniture turns with it. */
export function turnRoom(doc: HouseDocument, id: string, by: QuarterTurn = 90): HouseEdit {
  const room = doc.rooms.find((r) => r.id === id);
  if (!room) {
    return refuse('That room is not in the house.');
  }
  const b = boundsOf(placedPolygon(room));
  const centre = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
  const origin = rotatePoint({ x: room.x - centre.x, y: room.y - centre.y }, by);
  const turned: HouseRoom = {
    ...room,
    rotationDeg: ((room.rotationDeg + by) % 360) as QuarterTurn,
    x: Math.round(centre.x + origin.x),
    y: Math.round(centre.y + origin.y),
  };
  const overlap = overlapReason(doc, turned);
  return overlap ? refuse(overlap) : settle(withRoom(doc, turned));
}

export function renameRoom(doc: HouseDocument, id: string, name: string): HouseEdit {
  const room = doc.rooms.find((r) => r.id === id);
  const trimmed = name.trim();
  if (!room) {
    return refuse('That room is not in the house.');
  }
  if (trimmed.length === 0 || trimmed.length > 100) {
    return refuse('A room name is 1 to 100 characters.');
  }
  return ok(withRoom(doc, { ...room, name: trimmed }));
}

/** A new shape for the room (and its scene, with furniture moved to suit, ADR-121). */
export function reshapeRoom(
  doc: HouseDocument,
  id: string,
  geometry: RoomGeometry,
  scene: SceneDocument,
): HouseEdit {
  const room = doc.rooms.find((r) => r.id === id);
  if (!room) {
    return refuse('That room is not in the house.');
  }
  const reshaped: HouseRoom = { ...room, geometry };
  const overlap = overlapReason(doc, reshaped);
  if (overlap) {
    return refuse(overlap);
  }
  return settle({ ...withRoom(doc, reshaped), scenes: { ...doc.scenes, [id]: scene } });
}

/**
 * Removes a room's own wall. Rooms on the other side of it become one room with it ({@link mergeRooms}); an outside wall,
 * or one between rooms that can't be made one, is opened instead ({@link openHouseWall}). One step either way.
 */
export function removeHouseWall(
  doc: HouseDocument,
  roomId: string,
  wallId: string,
): HouseEdit & {
  /** The room that stayed, and the names of those that went into it. */
  readonly merged?: { readonly roomId: string; readonly names: readonly string[] };
  /** Why rooms that share the wall stayed separate. */
  readonly apart?: string;
} {
  const facing = sharedStretches(doc.rooms).flatMap(({ a, b }) =>
    a.roomId === roomId && a.wallId === wallId ? [b] : b.roomId === roomId && b.wallId === wallId ? [a] : [],
  );
  if (facing.length === 0) return openHouseWall(doc, roomId, wallId);

  let next = doc;
  let current = roomId;
  const names: string[] = [];
  const done = new Set<string>();
  for (const other of facing) {
    if (done.has(other.roomId)) continue;
    done.add(other.roomId);
    // The first merge splits a wall that two rooms share, so it is found again by the other room's side of it.
    const between = sharedStretches(next.rooms)
      .map(({ a, b }) => (a.roomId === current ? { mine: a, theirs: b } : { mine: b, theirs: a }))
      .filter((s) => s.mine.roomId === current && s.theirs.roomId === other.roomId)
      .filter(
        (s) =>
          s.theirs.wallId === other.wallId &&
          (current !== roomId || s.mine.wallId === wallId || next !== doc),
      )
      .sort((p, q) => q.mine.to - q.mine.from - (p.mine.to - p.mine.from))[0];
    const a = next.rooms.find((r) => r.id === current);
    const b = next.rooms.find((r) => r.id === other.roomId);
    if (!between || !a || !b) return apart(doc, roomId, wallId, 'they no longer share that wall');
    const keep = roomToKeep(a, b, isNewRoom);
    const result = mergeRooms(
      { room: a, scene: next.scenes[a.id] },
      { room: b, scene: next.scenes[b.id] },
      { aWall: between.mine.wallId, bWall: between.theirs.wallId },
      keep,
    );
    if (!result.ok) return apart(doc, roomId, wallId, result.reason);
    const { from, into } = result.merge;
    const scenes = { ...next.scenes, [into]: result.scene };
    delete scenes[from];
    const went = keep === 'a' ? b : a;
    names.push(went.name);
    next = {
      ...next,
      rooms: next.rooms.filter((r) => r.id !== from).map((r) => (r.id === into ? result.room : r)),
      scenes,
      merges: [...(next.merges ?? []), result.merge],
    };
    current = into;
  }
  const settled = settle(next);
  if (!settled.ok) return apart(doc, roomId, wallId, settled.reason.replace(/\.$/, ''));
  const kept = next.rooms.find((r) => r.id === current);
  // A room that stayed for one merge can go in the next: never listed as gone into itself.
  return { ...settled, merged: { roomId: current, names: names.filter((n) => n !== kept?.name) } };
}

const apart = (doc: HouseDocument, roomId: string, wallId: string, reason: string) => ({
  ...openHouseWall(doc, roomId, wallId),
  apart: reason,
});

/**
 * Removes a room's own wall ({@link openWall}). Where another room shares it the two rooms join up, so the neighbour's
 * doors and windows in that stretch go too: they would be left standing in the open. One step for both rooms.
 */
export function openHouseWall(doc: HouseDocument, roomId: string, wallId: string): HouseEdit {
  const room = doc.rooms.find((r) => r.id === roomId);
  const opened = room ? openWall(room.geometry, wallId) : null;
  if (!room || !opened) {
    return refuse('That wall is already open, or no longer there.');
  }
  let next = withRoom(doc, { ...room, geometry: opened.geometry });
  for (const { a, b } of sharedStretches(doc.rooms)) {
    const [mine, theirs] = a.roomId === roomId && a.wallId === wallId ? [a, b] : [b, a];
    if (mine.roomId !== roomId || mine.wallId !== wallId) continue;
    const neighbour = next.rooms.find((r) => r.id === theirs.roomId);
    if (!neighbour) continue;
    let geometry = neighbour.geometry;
    for (const o of geometry.openings) {
      const centre = o.offsetMm + o.widthMm / 2;
      if (o.wallId !== theirs.wallId || centre < theirs.from || centre > theirs.to) continue;
      // A wall the neighbour removed stays removed: it may reach past this one.
      if (!isOpenWall(neighbour.geometry, o)) geometry = removeOpening(geometry, o.id);
    }
    if (geometry !== neighbour.geometry) next = withRoom(next, { ...neighbour, geometry });
  }
  return settle(next);
}

/** Removes the room and its furniture, and any stair standing in it. */
export function removeRoom(doc: HouseDocument, id: string): HouseEdit {
  if (!doc.rooms.some((r) => r.id === id)) {
    return refuse('That room is not in the house.');
  }
  const rooms = doc.rooms.filter((r) => r.id !== id);
  const scenes = { ...doc.scenes };
  delete scenes[id];
  const floors = doc.layout.floors;
  const stairs = doc.layout.stairs.filter((s) => stairProblem(s, floors, rooms, doc.layout.stairs) === null);
  return settle({ ...doc, rooms, scenes, layout: { ...doc.layout, stairs } });
}

// ---- Furniture and finishes ----

/** Moves an item to a house point; into the room there if that is another room. */
export function moveItemInHouse(
  doc: HouseDocument,
  fromRoomId: string,
  itemId: string,
  at: { x: number; y: number },
  rotationDeg: number,
): HouseEdit & { roomId?: string; itemId?: string } {
  if (fromRoomId === GARDEN) {
    return moveFromGarden(doc, itemId, at, rotationDeg);
  }
  const move = placeItemInHouse(doc.rooms, doc.scenes, fromRoomId, itemId, at, rotationDeg);
  if (move) {
    return { ok: true, doc: { ...doc, scenes: move.scenes }, roomId: move.roomId, itemId: move.itemId };
  }
  // Outside every room: onto the plot, from a ground-floor room (PLAN section 21.4).
  const from = doc.rooms.find((r) => r.id === fromRoomId);
  const scene = doc.scenes[fromRoomId];
  const item = scene?.items.find((i) => i.id === itemId);
  if (!from || !scene || !item) {
    return refuse('That item is not in the house.');
  }
  if (from.floorLevel !== 0) {
    return refuse('Upstairs, furniture stays inside the rooms.');
  }
  if (!inGarden(doc, at)) {
    const hasPlot = (doc.layout.plot?.outline.length ?? 0) >= 3;
    return refuse(
      hasPlot ? 'Furniture stays inside the rooms or on the plot.' : 'Furniture stays inside the rooms.',
    );
  }
  const added = addGardenItem(doc.garden, {
    ...item,
    position: { ...item.position, x: at.x, y: at.y },
    rotationDeg: normaliseDegrees(rotationDeg),
  });
  if (!added) {
    return refuse(`A garden has at most ${OUTDOOR_LIMITS.maxGardenItems} items.`);
  }
  return {
    ok: true,
    doc: {
      ...doc,
      scenes: {
        ...doc.scenes,
        [fromRoomId]: { ...scene, items: scene.items.filter((i) => i.id !== itemId) },
      },
      garden: added.garden,
    },
    roomId: GARDEN,
    itemId: added.id,
  };
}

function moveFromGarden(
  doc: HouseDocument,
  itemId: string,
  at: { x: number; y: number },
  rotationDeg: number,
): HouseEdit & { roomId?: string; itemId?: string } {
  const item = doc.garden.items.find((i) => i.id === itemId);
  if (!item) {
    return refuse('That item is not in the garden.');
  }
  const room = roomAt(doc.rooms, 0, at);
  if (room && doc.scenes[room.id]) {
    const scene = doc.scenes[room.id];
    const local = toRoom(room, at);
    const id = nextItemId(scene);
    const moved: SceneItem = {
      ...item,
      id,
      position: { ...item.position, x: Math.round(local.x), y: Math.round(local.y) },
      rotationDeg: normaliseDegrees(rotationDeg - room.rotationDeg),
    };
    return {
      ok: true,
      doc: {
        ...doc,
        scenes: { ...doc.scenes, [room.id]: { ...scene, items: [...scene.items, moved] } },
        garden: { ...doc.garden, items: doc.garden.items.filter((i) => i.id !== itemId) },
      },
      roomId: room.id,
      itemId: id,
    };
  }
  if (!inGarden(doc, at)) {
    return refuse('Things in the garden stay on the plot, outside the house.');
  }
  return {
    ok: true,
    doc: { ...doc, garden: moveGardenItem(doc.garden, itemId, at, rotationDeg) },
    roomId: GARDEN,
    itemId,
  };
}

// ---- The plot, the ground and the garden (PLAN section 21) ----

const plotOf = (doc: HouseDocument): HousePlot => doc.layout.plot ?? emptyPlot();

function withLayoutPlot(doc: HouseDocument, plot: HousePlot): HouseEdit {
  const layout: HouseLayout = { ...doc.layout, schemaVersion: OUTDOOR_LIMITS.layoutSchemaVersion, plot };
  const errors = validateHouseLayout(layout);
  return errors.length > 0 ? refuse(errors[0]) : ok({ ...doc, layout });
}

export function setPlotOutline(doc: HouseDocument, outline: readonly PlotPoint[]): HouseEdit {
  return withLayoutPlot(doc, {
    ...plotOf(doc),
    outline: outline.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })),
  });
}

/** Changes the ground: its mode, cover, height points or areas (each tool's result is one undo step). */
export function setGround(doc: HouseDocument, change: Partial<HouseGround>): HouseEdit {
  const plot = plotOf(doc);
  return withLayoutPlot(doc, { ...plot, ground: { ...plot.ground, ...change } });
}

/** Garden shapes are checked on their own; items are checked against the catalogue where they are placed. */
function withGarden(doc: HouseDocument, garden: HouseGarden): HouseEdit {
  const errors = validateGarden({ ...garden, items: [] }, () => undefined);
  return errors.length > 0 ? refuse(errors[0]) : ok({ ...doc, garden });
}

export function putGardenShape<K extends GardenKind>(
  doc: HouseDocument,
  kind: K,
  element: HouseGarden[K][number],
): HouseEdit {
  return withGarden(doc, putGardenElement(doc.garden, kind, element));
}

export function removeGardenShape(doc: HouseDocument, kind: GardenKind, id: string): HouseEdit {
  return ok({ ...doc, garden: removeGardenElement(doc.garden, kind, id) });
}

/** The garden's items replaced (the planner's item tools work on them as a scene). */
export function setGardenItems(doc: HouseDocument, items: readonly SceneItem[]): HouseEdit {
  return items === doc.garden.items ? ok(doc) : ok({ ...doc, garden: { ...doc.garden, items } });
}

/** Items added to the garden at once (a catalogue drop, or a Rocky area's rocks). */
export function addGardenItems(
  doc: HouseDocument,
  items: readonly Omit<SceneItem, 'id'>[],
): HouseEdit & { ids?: string[] } {
  let garden = doc.garden;
  const ids: string[] = [];
  for (const item of items) {
    const added = addGardenItem(garden, item);
    if (!added) {
      return refuse(`A garden has at most ${OUTDOOR_LIMITS.maxGardenItems} items.`);
    }
    garden = added.garden;
    ids.push(added.id);
  }
  return { ok: true, doc: { ...doc, garden }, ids };
}

/**
 * True when the point is on the plot and outside every ground-floor room's walls: where a dropped or carried item
 * joins the garden. A house whose plot has no outline yet has no garden.
 */
export function inGarden(doc: HouseDocument, at: { x: number; y: number }): boolean {
  const plot = doc.layout.plot;
  return (
    !!plot &&
    plot.outline.length >= 3 &&
    onPlot(plot, at) &&
    !doc.rooms.some(
      (r) =>
        r.floorLevel === 0 &&
        pointInPolygon(
          at,
          offsetPolygon(placedPolygon(r), Math.max(0, ...r.geometry.walls.map((w) => w.thicknessMm))),
        ),
    )
  );
}

export function setRoomScene(doc: HouseDocument, roomId: string, scene: SceneDocument): HouseEdit {
  if (!doc.scenes[roomId]) {
    return refuse('That room is not in the house.');
  }
  return doc.scenes[roomId] === scene ? ok(doc) : ok({ ...doc, scenes: { ...doc.scenes, [roomId]: scene } });
}

/** Paints every wall of every room on the floor (one undo step). */
export function paintFloor(doc: HouseDocument, level: number, finish: WallFinish): HouseEdit {
  const scenes = { ...doc.scenes };
  for (const room of doc.rooms.filter((r) => r.floorLevel === level)) {
    const scene = scenes[room.id];
    if (scene) {
      scenes[room.id] = setWallFinish(scene, null, finish);
    }
  }
  return ok({ ...doc, scenes });
}

export function setOutsideFinishes(doc: HouseDocument, finishes: HouseFinishes): HouseEdit {
  const errors = validateHouseFinishes(finishes);
  return errors.length > 0 ? refuse(errors[0]) : ok({ ...doc, finishes });
}

// ---- Floors ----

export function addHouseFloor(doc: HouseDocument, where: 'above' | 'below'): HouseEdit {
  const floors = addFloor(doc.layout.floors, where);
  return floors
    ? ok({ ...doc, layout: { ...doc.layout, floors } })
    : refuse(`A house has at most ${HOUSE_LIMITS.maxFloors} floors.`);
}

export function removeHouseFloor(doc: HouseDocument, level: number): HouseEdit {
  const levelsInUse = new Set([
    ...doc.layout.stairs.flatMap((s) => [s.level, s.level + 1]),
    ...doc.layout.roofs.map((r) => r.level),
  ]);
  if (!canRemoveFloor(doc.layout.floors, level, { rooms: doc.rooms, levelsInUse })) {
    return refuse('Only an empty top or bottom floor, other than the ground floor, can be removed.');
  }
  return ok({
    ...doc,
    layout: { ...doc.layout, floors: doc.layout.floors.filter((f) => f.level !== level) },
  });
}

export function updateFloor(
  doc: HouseDocument,
  level: number,
  change: Partial<Pick<HouseFloor, 'name' | 'heightMm'>>,
): HouseEdit {
  if (!doc.layout.floors.some((f) => f.level === level)) {
    return refuse('That floor is not in the house.');
  }
  const floors = doc.layout.floors.map((f) => (f.level === level ? { ...f, ...change } : f));
  const layout = { ...doc.layout, floors };
  const errors = validateHouseLayout(layout);
  return errors.length > 0 ? refuse(errors[0]) : settle({ ...doc, layout });
}

// ---- Stairs and roofs ----

export function putStair(doc: HouseDocument, stair: HouseStair): HouseEdit {
  const stairs = doc.layout.stairs.some((s) => s.id === stair.id)
    ? doc.layout.stairs.map((s) => (s.id === stair.id ? stair : s))
    : [...doc.layout.stairs, stair];
  const layout = { ...doc.layout, stairs };
  const errors = validateHouseLayout(layout);
  if (errors.length > 0) {
    return refuse(errors[0]);
  }
  const problem = stairProblem(stair, layout.floors, doc.rooms, stairs);
  return problem ? refuse(problem) : ok({ ...doc, layout });
}

export function removeStair(doc: HouseDocument, id: string): HouseEdit {
  return ok({ ...doc, layout: { ...doc.layout, stairs: doc.layout.stairs.filter((s) => s.id !== id) } });
}

export function putRoof(doc: HouseDocument, roof: HouseRoof): HouseEdit {
  const roofs = doc.layout.roofs.some((r) => r.id === roof.id)
    ? doc.layout.roofs.map((r) => (r.id === roof.id ? roof : r))
    : [...doc.layout.roofs, roof];
  const layout = { ...doc.layout, roofs };
  const errors = validateHouseLayout(layout);
  return errors.length > 0 ? refuse(errors[0]) : ok({ ...doc, layout });
}

export function removeRoof(doc: HouseDocument, id: string): HouseEdit {
  return ok({ ...doc, layout: { ...doc.layout, roofs: doc.layout.roofs.filter((r) => r.id !== id) } });
}

/** Cover the house: the floor's roof pieces are replaced by new ones over its rooms. */
export function coverHouse(doc: HouseDocument, level: number, type: RoofType): HouseEdit {
  const kept = doc.layout.roofs.filter((r) => r.level !== level);
  const used = new Set([...doc.layout.stairs.map((s) => s.id), ...kept.map((r) => r.id)]);
  let n = 1;
  const pieces = coverFloor(doc.rooms, level, type, () => {
    while (used.has(`r${n}`)) {
      n++;
    }
    used.add(`r${n}`);
    return `r${n}`;
  });
  if (pieces.length === 0) {
    return refuse('There are no rooms on this floor to cover.');
  }
  const next = { ...doc.layout, roofs: [...kept, ...pieces] };
  const errors = validateHouseLayout(next);
  return errors.length > 0 ? refuse(errors[0]) : ok({ ...doc, layout: next });
}

// ---- Saving ----

/** What changed since the last save: what the one house save sends (PLAN section 20.7). */
export interface HouseChanges {
  readonly layout: boolean;
  readonly finishes: boolean;
  readonly garden: boolean;
  /** Rooms made since, to create (client keys). */
  readonly created: string[];
  /** Saved rooms no longer in the house, to delete. */
  readonly deleted: string[];
  /** Saved rooms whose name, floor, position, turn or shape changed. */
  readonly rooms: string[];
  /** Rooms (saved or new) whose scene changed. */
  readonly scenes: string[];
}

const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

export function houseChanges(saved: HouseDocument, current: HouseDocument): HouseChanges {
  const before = new Map(saved.rooms.map((r) => [r.id, r]));
  const now = new Set(current.rooms.map((r) => r.id));
  const created = current.rooms.filter((r) => !before.has(r.id)).map((r) => r.id);
  return {
    layout: !same(saved.layout, current.layout),
    finishes: !same(saved.finishes, current.finishes),
    garden: !same(saved.garden, current.garden),
    created,
    deleted: saved.rooms.filter((r) => !now.has(r.id)).map((r) => r.id),
    rooms: current.rooms.filter((r) => before.has(r.id) && !same(before.get(r.id), r)).map((r) => r.id),
    scenes: current.rooms
      .filter((r) => !before.has(r.id) || !same(saved.scenes[r.id], current.scenes[r.id]))
      .map((r) => r.id),
  };
}

export const hasHouseChanges = (c: HouseChanges): boolean =>
  c.layout ||
  c.finishes ||
  c.garden ||
  c.created.length + c.deleted.length + c.rooms.length + c.scenes.length > 0;
