import type { DoorProperties, GeometryOpening } from '@spacecraft/shared/models';
import type { Point } from '../geometry/math';
import { opensWholeWall } from '../geometry/open-wall';
import { along, facing, gapBetween, overlapAlong, type PlacedWall, placedWalls } from './place';
import { HOUSE_LIMITS, type HouseRoom } from './types';

/**
 * Joined rooms (PLAN section 20.2, ADR-142). Two walls of rooms on the same floor are one wall where they face each
 * other, run alongside and the gap between their inside faces is at most the thicker wall plus a tolerance. Nothing
 * is stored: the shared stretches are worked out from the placed rooms whenever they change.
 */

export interface SharedStretch {
  readonly a: {
    readonly roomId: string;
    readonly wallId: string;
    readonly from: number;
    readonly to: number;
  };
  readonly b: {
    readonly roomId: string;
    readonly wallId: string;
    readonly from: number;
    readonly to: number;
  };
  /** Gap between the two inside faces (0 for rooms traced against each other). */
  readonly gapMm: number;
  readonly thicknessMm: number;
}

/** Every shared stretch between rooms on one floor. `a` is the room whose id sorts first, which draws the wall. */
export function sharedStretches(rooms: readonly HouseRoom[]): SharedStretch[] {
  const sorted = [...rooms].sort((p, q) => (p.id < q.id ? -1 : p.id > q.id ? 1 : 0));
  const walls = sorted.map(placedWalls);
  const result: SharedStretch[] = [];
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      if (sorted[i].floorLevel !== sorted[j].floorLevel) {
        continue;
      }
      for (const wa of walls[i]) {
        for (const wb of walls[j]) {
          const stretch = shared(wa, wb);
          if (stretch) {
            result.push(stretch);
          }
        }
      }
    }
  }
  return result;
}

function shared(wa: PlacedWall, wb: PlacedWall): SharedStretch | null {
  if (!facing(wa, wb)) {
    return null;
  }
  const gap = gapBetween(wa, wb);
  const thickness = Math.max(wa.thicknessMm, wb.thicknessMm);
  if (gap < -HOUSE_LIMITS.joinToleranceMm || gap > thickness + HOUSE_LIMITS.joinToleranceMm) {
    return null;
  }
  const onA = overlapAlong(wa, wb);
  const onB = overlapAlong(wb, wa);
  if (!onA || !onB) {
    return null;
  }
  return {
    a: { roomId: wa.roomId, wallId: wa.wallId, from: onA[0], to: onA[1] },
    b: { roomId: wb.roomId, wallId: wb.wallId, from: onB[0], to: onB[1] },
    gapMm: Math.max(0, gap),
    thicknessMm: thickness,
  };
}

/** An opening cut through a wall piece, its offset measured from the piece's start. */
export interface PieceOpening {
  readonly roomId: string;
  readonly openingId: string;
  readonly type: string;
  readonly style: string | null;
  readonly offsetMm: number;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly sillMm: number;
  readonly door: DoorProperties | null;
  /** True when the opening belongs to the other room, so it faces the other way. */
  readonly fromOtherSide: boolean;
}

/**
 * A stretch of wall to build: along the room's inside face from `a` to `b`, filling the band between `inner` and
 * `outer` millimetres along the outward normal `n`. An outside piece fills 0..thickness; a shared piece fills the gap
 * between the two rooms, or is centred on the joint at the wall's thickness when the gap is smaller.
 */
export interface WallPiece {
  readonly roomId: string;
  readonly wallId: string;
  readonly kind: 'outside' | 'shared';
  readonly other: { readonly roomId: string; readonly wallId: string } | null;
  readonly a: Point;
  readonly b: Point;
  readonly n: Point;
  /** Where the piece lies along the wall, from the wall's `from` corner. */
  readonly from: number;
  readonly to: number;
  readonly inner: number;
  readonly outer: number;
  readonly heightMm: number;
  readonly openings: readonly PieceOpening[];
  /**
   * The wall was removed here ({@link openWall}), by this room or the one beyond: nothing is built, and the opening named
   * is the one to remove to put the wall back.
   */
  readonly open: { readonly roomId: string; readonly openingId: string } | null;
}

/** The opening that takes a whole placed wall out, if one does. */
function openingOfWall(wall: PlacedWall): GeometryOpening | undefined {
  return wall.openings.find((o) => opensWholeWall(o, wall.length, wall.ceilingMm));
}

/** The pieces of every wall on a floor: outside stretches by their room, shared stretches once. */
export function wallPieces(rooms: readonly HouseRoom[]): WallPiece[] {
  const stretches = sharedStretches(rooms);
  const wallsByKey = new Map<string, PlacedWall>();
  for (const room of rooms) {
    for (const w of placedWalls(room)) {
      wallsByKey.set(`${w.roomId}/${w.wallId}`, w);
    }
  }
  const pieces: WallPiece[] = [];
  for (const wall of wallsByKey.values()) {
    // Stretches this wall takes part in, as the drawing room (a) or the other one (b).
    const mine = stretches.flatMap((s) =>
      s.a.roomId === wall.roomId && s.a.wallId === wall.wallId
        ? [{ from: s.a.from, to: s.a.to, draw: true, s, otherKey: `${s.b.roomId}/${s.b.wallId}` }]
        : s.b.roomId === wall.roomId && s.b.wallId === wall.wallId
          ? [{ from: s.b.from, to: s.b.to, draw: false, s, otherKey: `${s.a.roomId}/${s.a.wallId}` }]
          : [],
    );
    mine.sort((p, q) => p.from - q.from);
    let cursor = 0;
    const outside = (from: number, to: number) => {
      if (to - from >= 1) {
        pieces.push(piece(wall, from, to, 'outside', null, 0, wall.thicknessMm));
      }
    };
    for (const m of mine) {
      const from = Math.max(m.from, cursor);
      if (m.to <= from) {
        continue;
      }
      outside(cursor, from);
      if (m.draw) {
        const other = wallsByKey.get(m.otherKey);
        const { gapMm, thicknessMm } = m.s;
        const [inner, outer] =
          gapMm >= thicknessMm ? [0, gapMm] : [gapMm / 2 - thicknessMm / 2, gapMm / 2 + thicknessMm / 2];
        pieces.push(
          piece(
            wall,
            from,
            m.to,
            'shared',
            other ?? null,
            inner,
            outer,
            other ? Math.max(wall.ceilingMm, other.ceilingMm) : wall.ceilingMm,
          ),
        );
      }
      cursor = m.to;
    }
    outside(cursor, wall.length);
  }
  return pieces;
}

function piece(
  wall: PlacedWall,
  from: number,
  to: number,
  kind: WallPiece['kind'],
  other: PlacedWall | null,
  inner: number,
  outer: number,
  heightMm = wall.ceilingMm,
): WallPiece {
  const at = (s: number): Point => ({ x: wall.a.x + wall.u.x * s, y: wall.a.y + wall.u.y * s });
  const own = openingOfWall(wall);
  const beyond = own || !other ? undefined : openingOfWall(other);
  const open = own
    ? { roomId: wall.roomId, openingId: own.id }
    : beyond && other
      ? { roomId: other.roomId, openingId: beyond.id }
      : null;
  const openings: PieceOpening[] = [];
  for (const o of open ? [] : wall.openings) {
    const centre = o.offsetMm + o.widthMm / 2;
    if (centre >= from && centre < to) {
      openings.push(asPieceOpening(wall.roomId, o, o.offsetMm - from, false));
    }
  }
  if (other && !open) {
    // The other room's openings on its side, mapped onto this wall: the walls run opposite ways.
    for (const o of other.openings) {
      const start = along(wall, {
        x: other.a.x + other.u.x * (o.offsetMm + o.widthMm),
        y: other.a.y + other.u.y * (o.offsetMm + o.widthMm),
      });
      const centre = start + o.widthMm / 2;
      if (centre >= from && centre < to) {
        openings.push(asPieceOpening(other.roomId, o, start - from, true));
      }
    }
  }
  return {
    roomId: wall.roomId,
    wallId: wall.wallId,
    kind,
    other: other ? { roomId: other.roomId, wallId: other.wallId } : null,
    a: at(from),
    b: at(to),
    n: wall.n,
    from,
    to,
    inner,
    outer,
    heightMm,
    openings: openings.sort((p, q) => p.offsetMm - q.offsetMm),
    open,
  };
}

function asPieceOpening(
  roomId: string,
  o: PlacedWall['openings'][number],
  offsetMm: number,
  fromOtherSide: boolean,
): PieceOpening {
  return {
    roomId,
    openingId: o.id,
    type: o.type,
    style: o.style ?? null,
    offsetMm: Math.round(offsetMm),
    widthMm: o.widthMm,
    heightMm: o.heightMm,
    sillMm: o.sillMm,
    door: o.door ?? null,
    fromOtherSide,
  };
}

/** The shared stretch a wall takes part in at a point along it, if any: which room is on the other side. */
export function otherSideAt(
  stretches: readonly SharedStretch[],
  roomId: string,
  wallId: string,
  alongMm: number,
): { readonly roomId: string; readonly wallId: string } | null {
  for (const s of stretches) {
    if (s.a.roomId === roomId && s.a.wallId === wallId && alongMm >= s.a.from && alongMm <= s.a.to) {
      return { roomId: s.b.roomId, wallId: s.b.wallId };
    }
    if (s.b.roomId === roomId && s.b.wallId === wallId && alongMm >= s.b.from && alongMm <= s.b.to) {
      return { roomId: s.a.roomId, wallId: s.a.wallId };
    }
  }
  return null;
}

/** A neighbour's door or window on a shared wall, in this room's wall coordinates, for cutting this side's face. */
export interface BorrowedOpening {
  readonly roomId: string;
  readonly wallId: string;
  /** The opening as this wall sees it: its offset measured along this wall from its `from` corner. */
  readonly opening: GeometryOpening;
  /** The room that owns it. */
  readonly ownerRoomId: string;
}

/**
 * The openings each room's wall faces must show although another room owns them: a door placed from one side of a
 * shared wall cuts through both (PLAN section 20.2). Only openings whose centre lies in the shared stretch count.
 */
export function borrowedOpenings(rooms: readonly HouseRoom[]): BorrowedOpening[] {
  const walls = new Map<string, PlacedWall>();
  for (const room of rooms) {
    for (const w of placedWalls(room)) {
      walls.set(`${w.roomId}/${w.wallId}`, w);
    }
  }
  const result: BorrowedOpening[] = [];
  const lend = (
    from: { roomId: string; wallId: string; from: number; to: number },
    to: { roomId: string; wallId: string },
  ) => {
    const owner = walls.get(`${from.roomId}/${from.wallId}`);
    const target = walls.get(`${to.roomId}/${to.wallId}`);
    if (!owner || !target) {
      return;
    }
    // A removed wall opens the whole stretch: openStretchesOf() has it, not a doorway cut in the face.
    if (openingOfWall(owner)) {
      return;
    }
    for (const o of owner.openings) {
      const centre = o.offsetMm + o.widthMm / 2;
      if (centre < from.from || centre > from.to) {
        continue;
      }
      // The walls run opposite ways, so the opening's far end on the owner's wall is its near end on this one.
      const end = o.offsetMm + o.widthMm;
      const start = along(target, { x: owner.a.x + owner.u.x * end, y: owner.a.y + owner.u.y * end });
      result.push({
        roomId: to.roomId,
        wallId: to.wallId,
        ownerRoomId: from.roomId,
        opening: { ...o, wallId: to.wallId, offsetMm: Math.round(start) },
      });
    }
  };
  for (const s of sharedStretches(rooms)) {
    lend(s.a, s.b);
    lend(s.b, s.a);
  }
  return result;
}

/**
 * Where a room's wall faces are open because a neighbour's side of a shared wall was removed: by room, then wall, as
 * distances along the wall from its `from` corner. A room's own removed walls aren't listed; its geometry says so.
 */
export function openStretchesOf(
  rooms: readonly HouseRoom[],
): Map<string, Map<string, { readonly from: number; readonly to: number }[]>> {
  const open = new Set<string>();
  for (const room of rooms) {
    for (const w of placedWalls(room)) {
      if (openingOfWall(w)) open.add(`${w.roomId}/${w.wallId}`);
    }
  }
  const result = new Map<string, Map<string, { from: number; to: number }[]>>();
  if (open.size === 0) {
    return result;
  }
  const put = (from: SharedStretch['a'], to: SharedStretch['a']) => {
    if (!open.has(`${from.roomId}/${from.wallId}`)) return;
    const walls = result.get(to.roomId) ?? new Map<string, { from: number; to: number }[]>();
    walls.set(to.wallId, [...(walls.get(to.wallId) ?? []), { from: to.from, to: to.to }]);
    result.set(to.roomId, walls);
  };
  for (const s of sharedStretches(rooms)) {
    put(s.a, s.b);
    put(s.b, s.a);
  }
  return result;
}
