import type {
  GeometryOpening,
  RoomGeometry,
  SceneDocument,
  SceneItem,
  WallFinish,
} from '@spacecraft/shared/models';
import { wallFrames } from '../geometry/edit';
import { GEOMETRY_LIMITS } from '../geometry/limits';
import { area, distance, type Point } from '../geometry/math';
import { isOpenWall } from '../geometry/open-wall';
import { normaliseCounterClockwise, validateGeometry } from '../geometry/validate';
import { normaliseDegrees } from '../scene/edit';
import { SCENE_LIMITS } from '../scene/limits';
import { type SharedStretch, sharedStretches } from './join';
import { rotatePoint, toHouse, toRoom } from './place';
import { HOUSE_LIMITS, type HouseRoom, type QuarterTurn } from './types';

/**
 * Two rooms made one when the wall between them is removed (ADR-165). The room that stays keeps its id, name, position,
 * floor and ceiling; the other's outline, doors, inside walls, furniture and paint join it. Other walls the two shared
 * become walls inside the room.
 */

/** A room that went into another, kept until the save so the server can move what the editor doesn't hold. */
export interface RoomMerge {
  readonly from: string;
  readonly into: string;
  /** A point of `from` in the coordinates of `into`: turned anticlockwise by `rotationDeg`, then moved by (dx, dy). */
  readonly dx: number;
  readonly dy: number;
  readonly rotationDeg: QuarterTurn;
  /** The walls of `from` that are still there, by the ids they have now. */
  readonly walls: Readonly<Record<string, string>>;
}

export type MergeResult =
  | {
      readonly ok: true;
      readonly room: HouseRoom;
      readonly scene: SceneDocument;
      readonly merge: RoomMerge;
    }
  | { readonly ok: false; readonly reason: string };

type Side = 'kept' | 'gone';
interface Source {
  readonly side: Side;
  readonly wallId: string;
  readonly thicknessMm: number;
}
/** A corner of the new outline and what the wall from it to the next corner was; null where two rooms' ends meet. */
interface Node {
  readonly p: Point;
  readonly wall: Source | null;
  /** Walls that went into this one because they run on in a straight line. */
  readonly joined: readonly Source[];
}

const NEAR_MM = 1.5;
const LINE_UP = "their walls don't line up well enough";

export function mergeRooms(
  a: { readonly room: HouseRoom; readonly scene: SceneDocument },
  b: { readonly room: HouseRoom; readonly scene: SceneDocument },
  /** The wall removed: one of `a`'s and the one of `b`'s that faces it. */
  between: { readonly aWall: string; readonly bWall: string },
  /** Which of the two stays. The other's furniture and photos move into it. */
  keep: 'a' | 'b',
): MergeResult {
  const [k, g] = keep === 'a' ? [a, b] : [b, a];
  const kWall = keep === 'a' ? between.aWall : between.bWall;
  const gWall = keep === 'a' ? between.bWall : between.aWall;
  const kept: HouseRoom = { ...k.room, geometry: normaliseCounterClockwise(k.room.geometry) };
  const gone: HouseRoom = { ...g.room, geometry: normaliseCounterClockwise(g.room.geometry) };
  const stretches = sharedStretches([kept, gone]);
  const removed = stretches
    .map((s) => sideOf(s, kept.id))
    .filter((s) => s.kept.wallId === kWall && s.gone.wallId === gWall)
    .sort((p, q) => q.kept.to - q.kept.from - (p.kept.to - p.kept.from))[0];
  if (!removed) return { ok: false, reason: 'they no longer share that wall' };

  const local = (p: Point): Point => rounded(toRoom(kept, toHouse(gone, p)));
  const outline = outlineOf(kept, gone, removed, local, stretches.length === 1);
  if (!outline) return { ok: false, reason: LINE_UP };
  const maxGap =
    Math.max(...[...kept.geometry.walls, ...gone.geometry.walls].map((w) => w.thicknessMm)) +
    HOUSE_LIMITS.joinToleranceMm +
    1;
  const { nodes, inside } = closeSlits(straighten(outline, false), maxGap);
  const loop = straighten(nodes, true);

  // ---- Ids: the kept room's stay, and a new one never repeats an old one, so photos and paint can't change walls ----
  const old = kept.geometry;
  const used = new Set(
    [...old.corners, ...old.walls, ...old.openings, ...(old.interiorWalls ?? [])].map((e) => e.id),
  );
  const fresh = (prefix: string): string => {
    let n = 1;
    while (used.has(`${prefix}${n}`)) n++;
    used.add(`${prefix}${n}`);
    return `${prefix}${n}`;
  };
  const taken = new Set<string>();
  const corners = loop.map((node) => {
    const same = old.corners.find((c) => !taken.has(c.id) && distance(c, node.p) < NEAR_MM);
    const id = same?.id ?? fresh('c');
    taken.add(id);
    return { id, x: node.p.x, y: node.p.y };
  });
  const wallMap: Record<string, string> = {};
  const finishes: Record<string, WallFinish> = { ...k.scene.finishes.walls };
  const finishIn = (scene: SceneDocument, wallId: string): WallFinish =>
    scene.finishes.walls[wallId] ?? scene.finishes.wallDefault;
  const paint = (id: string, finish: WallFinish): void => {
    if (JSON.stringify(finish) === JSON.stringify(k.scene.finishes.wallDefault)) delete finishes[id];
    else finishes[id] = finish;
  };
  const keptWall = old.walls.find((w) => w.id === kWall);
  const walls = loop.map((node, i) => {
    const source = node.wall;
    let id: string;
    if (source?.side === 'kept' && !taken.has(source.wallId)) {
      id = source.wallId;
    } else {
      id = fresh('w');
      if (source) paint(id, finishIn(source.side === 'kept' ? k.scene : g.scene, source.wallId));
    }
    taken.add(id);
    for (const s of [...(source ? [source] : []), ...node.joined]) {
      if (s.side === 'gone') wallMap[s.wallId] ??= id;
    }
    return {
      id,
      from: corners[i].id,
      to: corners[(i + 1) % corners.length].id,
      thicknessMm: source?.thicknessMm ?? keptWall?.thicknessMm ?? GEOMETRY_LIMITS.wallThicknessMm,
    };
  });

  const interiorWalls = [
    ...(old.interiorWalls ?? []),
    ...(gone.geometry.interiorWalls ?? []).map((w) => {
      const id = fresh('i');
      wallMap[w.id] = id;
      paint(id, finishIn(g.scene, w.id));
      return { ...w, id, from: local(w.from), to: local(w.to) };
    }),
    ...inside.map((w) => ({ id: fresh('i'), from: w.from, to: w.to, thicknessMm: w.thicknessMm })),
  ];

  const ceilingHeightMm = Math.max(old.ceilingHeightMm, gone.geometry.ceilingHeightMm);
  const shape: RoomGeometry = {
    ...old,
    ceilingHeightMm,
    corners,
    walls,
    openings: [],
    ...(interiorWalls.length > 0 ? { interiorWalls } : {}),
  };
  const openings: GeometryOpening[] = [];
  for (const [room, wallId, cut, at] of [
    [kept, kWall, removed.kept, (p: Point) => p],
    [gone, gWall, removed.gone, local],
  ] as const) {
    for (const o of room.geometry.openings) {
      const open = isOpenWall(room.geometry, o);
      const centre = o.offsetMm + o.widthMm / 2;
      // What was in the wall that went goes with it.
      if (o.wallId === wallId && (open || (centre >= cut.from && centre <= cut.to))) continue;
      const placed = placeOpening(shape, room.geometry, o, at);
      if (!placed) return { ok: false, reason: 'another wall they share has a door or window in it' };
      openings.push({
        ...o,
        ...placed,
        id: room === kept ? o.id : fresh('o'),
        heightMm: open ? ceilingHeightMm : o.heightMm,
      });
    }
  }
  const geometry: RoomGeometry = { ...shape, openings };
  if (validateGeometry(geometry).length > 0) return { ok: false, reason: LINE_UP };

  // ---- The other room's furniture and dimension lines, where they stood ----
  const rotationDeg = ((((gone.rotationDeg - kept.rotationDeg) % 360) + 360) % 360) as QuarterTurn;
  const items = joinItems(k.scene.items, g.scene.items, local, rotationDeg);
  if (items.length > SCENE_LIMITS.maxItems) {
    return { ok: false, reason: `one room can hold at most ${SCENE_LIMITS.maxItems} items` };
  }
  const measures = [
    ...(k.scene.measures ?? []),
    ...(g.scene.measures ?? []).map((m) => ({ ...m, a: local(m.a), b: local(m.b) })),
  ].slice(0, SCENE_LIMITS.maxMeasures);
  const numbered = measures.map((m, i) => ({ ...m, id: `m${i + 1}` }));
  const origin = local({ x: 0, y: 0 });
  return {
    ok: true,
    room: { ...kept, geometry },
    scene: {
      ...k.scene,
      items,
      finishes: { ...k.scene.finishes, walls: finishes },
      ...(numbered.length > 0 ? { measures: numbered } : {}),
    },
    merge: { from: gone.id, into: kept.id, dx: origin.x, dy: origin.y, rotationDeg, walls: wallMap },
  };
}

/** The bigger room stays, except that a saved room is never merged into one the server doesn't know yet. */
export function roomToKeep(a: HouseRoom, b: HouseRoom, isNew: (id: string) => boolean): 'a' | 'b' {
  if (isNew(a.id) !== isNew(b.id)) return isNew(a.id) ? 'b' : 'a';
  return area(b.geometry.corners) > area(a.geometry.corners) + 1 ? 'b' : 'a';
}

const rounded = (p: Point): Point => ({ x: Math.round(p.x) || 0, y: Math.round(p.y) || 0 });

function sideOf(s: SharedStretch, keptId: string): { kept: SharedStretch['a']; gone: SharedStretch['a'] } {
  return s.a.roomId === keptId ? { kept: s.a, gone: s.b } : { kept: s.b, gone: s.a };
}

/** Round the kept room, across where the wall was, round the other room, and back. */
function outlineOf(
  kept: HouseRoom,
  gone: HouseRoom,
  cut: { readonly kept: SharedStretch['a']; readonly gone: SharedStretch['a'] },
  local: (p: Point) => Point,
  /** Ends closer than a wall can be long are taken as lined up. Not when a slit between other shared walls starts there. */
  snapEnds: boolean,
): Node[] | null {
  const snap = snapEnds ? GEOMETRY_LIMITS.minWallLengthMm : NEAR_MM;
  const half = (
    geometry: RoomGeometry,
    wallId: string,
    from: number,
    to: number,
    side: Side,
    at: (p: Point) => Point,
  ): Node[] | null => {
    const frames = wallFrames(geometry);
    const start = frames.findIndex((f) => f.wall.id === wallId);
    if (start < 0) return null;
    const cutWall = frames[start];
    const point = (s: number): Point =>
      at({ x: cutWall.from.x + cutWall.ux * s, y: cutWall.from.y + cutWall.uy * s });
    const source = (f: (typeof frames)[number]): Source => ({
      side,
      wallId: f.wall.id,
      thicknessMm: f.wall.thicknessMm,
    });
    const nodes: Node[] = [];
    if (cutWall.length - to >= snap) nodes.push({ p: point(to), wall: source(cutWall), joined: [] });
    for (let i = 1; i < frames.length; i++) {
      const f = frames[(start + i) % frames.length];
      nodes.push({ p: at(f.from), wall: source(f), joined: [] });
    }
    if (from >= snap) {
      nodes.push({ p: at(cutWall.from), wall: source(cutWall), joined: [] });
      nodes.push({ p: point(from), wall: null, joined: [] });
    } else {
      nodes.push({ p: at(cutWall.from), wall: null, joined: [] });
    }
    return nodes;
  };
  const one = half(kept.geometry, cut.kept.wallId, cut.kept.from, cut.kept.to, 'kept', (p) => ({
    x: p.x,
    y: p.y,
  }));
  const two = half(gone.geometry, cut.gone.wallId, cut.gone.from, cut.gone.to, 'gone', local);
  return one && two ? [...one, ...two].map((n) => ({ ...n, p: rounded(n.p) })) : null;
}

const direction = (a: Point, b: Point): Point => {
  const d = distance(a, b) || 1;
  return { x: (b.x - a.x) / d, y: (b.y - a.y) / d };
};
const crossOf = (u: Point, v: Point): number => u.x * v.y - u.y * v.x;
const dotOf = (u: Point, v: Point): number => u.x * v.x + u.y * v.y;

/** Takes out corners that are none: two at one place, or one in the middle of a straight wall. */
function straighten(nodes: readonly Node[], spikes: boolean): Node[] {
  const out = [...nodes];
  for (let i = 0; i < out.length && out.length > 3;) {
    const n = out.length;
    const before = out[(i - 1 + n) % n];
    const node = out[i];
    const after = out[(i + 1) % n];
    if (distance(node.p, after.p) < NEAR_MM) {
      out.splice(i, 1);
      i = 0;
      continue;
    }
    const u = direction(before.p, node.p);
    const v = direction(node.p, after.p);
    const shorter = Math.min(distance(before.p, node.p), distance(node.p, after.p));
    const straight = Math.abs(crossOf(u, v)) * shorter < NEAR_MM && Math.abs(crossOf(u, v)) < 0.02;
    if (distance(before.p, node.p) >= NEAR_MM && straight && (spikes || dotOf(u, v) > 0)) {
      const joined = joinWalls(before, node, distance(before.p, node.p) >= distance(node.p, after.p));
      out[(i - 1 + n) % n] = { p: before.p, ...joined };
      out.splice(i, 1);
      i = 0;
      continue;
    }
    i++;
  }
  return out;
}

/** The wall two in a line become: the kept room's if either is, otherwise the longer. */
function joinWalls(a: Node, b: Node, aLonger: boolean): Pick<Node, 'wall' | 'joined'> {
  const [first, second] = aLonger ? [a, b] : [b, a];
  const wall = [first.wall, second.wall].find((w) => w?.side === 'kept') ?? first.wall ?? second.wall;
  const all = [first.wall, second.wall, ...a.joined, ...b.joined];
  return { wall, joined: all.filter((w): w is Source => !!w && w !== wall) };
}

interface InsideWall {
  readonly from: Point;
  readonly to: Point;
  readonly thicknessMm: number;
}

/**
 * Where the rooms shared another wall, the outline now runs up one side of it and down the other: a slit as wide as the
 * wall. The outline closes over it and the wall stands inside the room.
 */
function closeSlits(start: readonly Node[], maxGap: number): { nodes: Node[]; inside: InsideWall[] } {
  let nodes = [...start];
  const inside: InsideWall[] = [];
  for (let i = 0; i < nodes.length && nodes.length > 4; i++) {
    const n = nodes.length;
    const at = (j: number): Node => nodes[(i + j) % n];
    // Down the slit from 0 to 1, across its end to `end`, and back up to the next corner.
    for (const end of [2, 1]) {
      const [a, b, c, d] = [at(0), at(1), at(end), at(end + 1)];
      const sides = [a.wall?.side, c.wall?.side];
      if (!sides.includes('kept') || !sides.includes('gone')) continue;
      const down = direction(a.p, b.p);
      const up = direction(c.p, d.p);
      const gap = distance(b.p, c.p);
      if (dotOf(down, up) > -0.9994 || gap > maxGap) continue;
      // The slit is outside the room: the outline turns right, twice, round its end.
      if (end === 2 && crossOf(down, direction(b.p, c.p)) >= 0) continue;
      const depth = Math.min(distance(a.p, b.p), distance(c.p, d.p));
      const left = rounded({ x: b.p.x - down.x * depth, y: b.p.y - down.y * depth });
      const right = rounded({ x: c.p.x + up.x * depth, y: c.p.y + up.y * depth });
      const middle = (p: Point, q: Point): Point => rounded({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 });
      const wall: InsideWall = {
        from: middle(left, right),
        to: middle(b.p, c.p),
        thicknessMm: Math.round(
          Math.max(gap, gap < NEAR_MM ? Math.max(a.wall?.thicknessMm ?? 0, c.wall?.thicknessMm ?? 0) : 50),
        ),
      };
      if (depth >= GEOMETRY_LIMITS.minWallLengthMm) inside.push(wall);
      const closed: Node[] = [
        ...(distance(a.p, left) >= NEAR_MM ? [a] : []),
        { p: left, wall: null, joined: [] },
        ...(distance(right, d.p) >= NEAR_MM ? [{ ...c, p: right }] : []),
      ];
      const rest = Array.from({ length: n - end - 1 }, (_, j) => nodes[(i + end + 1 + j) % n]);
      nodes = straighten([...closed, ...rest], false);
      i = -1;
      break;
    }
  }
  return { nodes, inside };
}

/** An opening's place on the wall of the new room that its old wall is part of, or null when that wall is gone. */
function placeOpening(
  shape: RoomGeometry,
  before: RoomGeometry,
  o: GeometryOpening,
  at: (p: Point) => Point,
): Pick<GeometryOpening, 'wallId' | 'offsetMm' | 'widthMm'> | null {
  const old = wallFrames(before).find((f) => f.wall.id === o.wallId);
  if (!old) return null;
  const point = (s: number): Point => at({ x: old.from.x + old.ux * s, y: old.from.y + old.uy * s });
  const [p, q] = [point(o.offsetMm), point(o.offsetMm + o.widthMm)];
  for (const f of wallFrames(shape)) {
    const u = { x: f.ux, y: f.uy };
    const from = (r: Point): Point => ({ x: r.x - f.from.x, y: r.y - f.from.y });
    if (dotOf(direction(p, q), u) < 0.999) continue;
    if (Math.abs(crossOf(u, from(p))) > 3 || Math.abs(crossOf(u, from(q))) > 3) continue;
    const start = dotOf(u, from(p));
    const end = dotOf(u, from(q));
    if (start < -2 || end > f.length + 2) continue;
    const offsetMm = Math.max(0, Math.round(start));
    return { wallId: f.wall.id, offsetMm, widthMm: Math.min(o.widthMm, Math.floor(f.length) - offsetMm) };
  }
  return null;
}

function joinItems(
  kept: readonly SceneItem[],
  gone: readonly SceneItem[],
  local: (p: Point) => Point,
  rotationDeg: number,
): SceneItem[] {
  const used = new Set(kept.map((i) => i.id));
  let n = 1;
  return [
    ...kept,
    ...gone.map((item) => {
      while (used.has(`i${n}`)) n++;
      const id = `i${n++}`;
      return {
        ...item,
        id,
        position: { ...item.position, ...local(item.position) },
        rotationDeg: normaliseDegrees(item.rotationDeg + rotationDeg),
      };
    }),
  ];
}

/** `merge`'s point of the room that went, in the room it went into (the same sum the server does). */
export function mergedPoint(merge: RoomMerge, p: Point): Point {
  const r = rotatePoint(p, merge.rotationDeg);
  return { x: r.x + merge.dx, y: r.y + merge.dy };
}
