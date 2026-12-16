import type { GeometryOpening, RoomGeometry } from '@spacecraft/shared/models';
import { describe, expect, it } from 'vitest';
import {
  addInteriorWall,
  addInteriorWallInMiddle,
  addOpeningAnywhere,
  applyRoomShape,
  interiorWall,
  interiorWallLength,
  interiorWallOutline,
  moveInteriorWall,
  moveInteriorWallEnd,
  removeInteriorWall,
  ROOM_SHAPES,
  roomShapeOutline,
  setInteriorWallLength,
  setInteriorWallThickness,
  setWallLengthKeepingAngles,
  snapDrawPoint,
  wallOutsideLength,
} from './build';
import { addOpening, geometryFromPoints, nextId, translate, wallFrame, wallFrames } from './edit';
import { GEOMETRY_LIMITS, styleOptions } from './limits';
import { roomSize } from './resize';
import { buildGeometry } from './shapes';
import { validateGeometry } from './validate';

const base = buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 });
const room = (points: [number, number][], openings: GeometryOpening[] = []): RoomGeometry => ({
  ...geometryFromPoints(
    points.map(([x, y]) => ({ x, y })),
    base,
  ),
  openings,
});
const corners = (g: RoomGeometry) => g.corners.map((c) => [c.x, c.y]);
const length = (g: RoomGeometry, wallId: string) => Math.round(wallFrame(g, wallId)?.length ?? 0);
const door = (id: string, wallId: string, offsetMm: number, widthMm = 820): GeometryOpening => ({
  id,
  wallId,
  type: 'door',
  offsetMm,
  widthMm,
  heightMm: 2040,
  sillMm: 0,
  door: { hinge: 'left', swing: 'in' },
});

const rect = room([
  [0, 0],
  [4000, 0],
  [4000, 3000],
  [0, 3000],
]);

describe('a wall length that keeps every angle (ADR-132)', () => {
  it('lengthens the south wall by moving the east wall out, so the room stays square', () => {
    const next = setWallLengthKeepingAngles(rect, 'w1', 4500) as RoomGeometry;
    expect(corners(next)).toEqual([
      [0, 0],
      [4500, 0],
      [4500, 3000],
      [0, 3000],
    ]);
    expect(length(next, 'w1')).toBe(4500);
  });

  it('shortens the north wall by moving the west wall in (the walk runs east to west there)', () => {
    const next = setWallLengthKeepingAngles(rect, 'w3', 3200) as RoomGeometry;
    expect(length(next, 'w3')).toBe(3200);
    expect(corners(next)).toEqual([
      [800, 0],
      [4000, 0],
      [4000, 3000],
      [800, 3000],
    ]);
  });

  it('keeps an angled wall at its angle and the room valid', () => {
    const angled = room([
      [0, 0],
      [4000, 0],
      [3000, 3000],
      [0, 3000],
    ]);
    const before = wallFrame(angled, 'w2');
    const next = setWallLengthKeepingAngles(angled, 'w1', 5000) as RoomGeometry;
    expect(length(next, 'w1')).toBe(5000);
    const after = wallFrame(next, 'w2');
    expect(after?.ux).toBeCloseTo(before?.ux ?? 0, 3);
    expect(after?.uy).toBeCloseTo(before?.uy ?? 0, 3);
    expect(validateGeometry(next)).toEqual([]);
  });

  it('keeps doors where they are on the moved wall', () => {
    const withDoor = { ...rect, openings: [door('o1', 'w2', 1000)] };
    const next = setWallLengthKeepingAngles(withDoor, 'w1', 5000) as RoomGeometry;
    expect(next.openings[0]).toMatchObject({ wallId: 'w2', offsetMm: 1000 });
  });

  it('refuses a length that would turn the room inside out, or an unknown wall', () => {
    expect(setWallLengthKeepingAngles(rect, 'w1', 50)).toBeNull();
    expect(setWallLengthKeepingAngles(rect, 'nope', 3000)).toBeNull();
  });

  it('refuses when the next wall runs straight on, since moving it changes nothing', () => {
    const straight = room([
      [0, 0],
      [2000, 0],
      [4000, 0],
      [4000, 3000],
      [0, 3000],
    ]);
    expect(setWallLengthKeepingAngles(straight, 'w1', 2500)).toBeNull();
  });

  it('returns the same room when the length is unchanged', () => {
    expect(setWallLengthKeepingAngles(rect, 'w1', 4000)).toBe(rect);
  });
});

describe('interior walls (ADR-130)', () => {
  it('adds, moves, lengthens, thickens and removes one, keeping the room valid', () => {
    const added = addInteriorWall(rect, { x: 2000, y: 0 }, { x: 2000, y: 1500 });
    expect(added?.wallId).toBe('i1');
    let g = added?.geometry as RoomGeometry;
    expect(validateGeometry(g)).toEqual([]);
    expect(interiorWall(g, 'i1')).toEqual({
      id: 'i1',
      from: { x: 2000, y: 0 },
      to: { x: 2000, y: 1500 },
      thicknessMm: 100,
    });

    g = moveInteriorWall(g, 'i1', 300, 0) as RoomGeometry;
    expect(interiorWall(g, 'i1')?.from).toEqual({ x: 2300, y: 0 });
    g = setInteriorWallLength(g, 'i1', 2000) as RoomGeometry;
    expect(interiorWall(g, 'i1')?.to).toEqual({ x: 2300, y: 2000 });
    g = setInteriorWallThickness(g, 'i1', 75) as RoomGeometry;
    expect(interiorWall(g, 'i1')?.thicknessMm).toBe(75);
    g = moveInteriorWallEnd(g, 'i1', 'to', { x: 3300, y: 2000.4 }) as RoomGeometry;
    expect(interiorWall(g, 'i1')?.to).toEqual({ x: 3300, y: 2000 });

    const removed = removeInteriorWall(g, 'i1');
    expect(removed.interiorWalls).toBeUndefined();
    expect(validateGeometry(removed)).toEqual([]);
  });

  it('gives each new wall an id no corner, wall, opening or interior wall uses', () => {
    const one = addInteriorWall(rect, { x: 500, y: 500 }, { x: 1500, y: 500 })?.geometry as RoomGeometry;
    const two = addInteriorWall(one, { x: 500, y: 900 }, { x: 1500, y: 900 });
    expect(two?.wallId).toBe('i2');
    expect(nextId(two?.geometry as RoomGeometry, 'i')).toBe('i3');
  });

  it('refuses a wall too short or too thin, and an unknown id', () => {
    expect(addInteriorWall(rect, { x: 0, y: 0 }, { x: 50, y: 0 })).toBeNull();
    const g = addInteriorWall(rect, { x: 0, y: 0 }, { x: 1000, y: 0 })?.geometry as RoomGeometry;
    expect(setInteriorWallLength(g, 'i1', 80)).toBeNull();
    expect(setInteriorWallThickness(g, 'i1', 40)).toBeNull();
    expect(moveInteriorWall(g, 'nope', 1, 1)).toBeNull();
  });

  it('stops at the most a room can have', () => {
    let g = rect;
    for (let n = 0; n < GEOMETRY_LIMITS.maxInteriorWalls; n++) {
      g = (
        addInteriorWall(g, { x: 100, y: 10 + n * 40 }, { x: 900, y: 10 + n * 40 }, 50) as {
          geometry: RoomGeometry;
        }
      ).geometry;
    }
    expect(addInteriorWall(g, { x: 1000, y: 100 }, { x: 2000, y: 100 })).toBeNull();
  });

  it('adds a wall in the middle of the room for keyboard users', () => {
    const added = addInteriorWallInMiddle(rect);
    const wall = interiorWall(added?.geometry as RoomGeometry, added?.wallId as string);
    expect(wall).toMatchObject({ from: { x: 1500, y: 1500 }, to: { x: 2500, y: 1500 } });
    expect(interiorWallLength(wall as never)).toBe(1000);
  });

  it('moves with the room when the whole room is moved', () => {
    const g = addInteriorWall(rect, { x: 500, y: 500 }, { x: 1500, y: 500 })?.geometry as RoomGeometry;
    expect(translate(g, 100, -100).interiorWalls?.[0]).toMatchObject({
      from: { x: 600, y: 400 },
      to: { x: 1600, y: 400 },
    });
  });
});

describe('room shapes for an existing room', () => {
  it.each(ROOM_SHAPES)('a %s fills the room box and validates', (shape) => {
    const result = applyRoomShape(rect, shape);
    expect(result).not.toBeNull();
    const g = result?.geometry as RoomGeometry;
    expect(validateGeometry(g)).toEqual([]);
    expect(roomSize(g)).toMatchObject({ widthMm: 4000, lengthMm: 3000, minX: 0, minY: 0 });
    expect(roomShapeOutline(shape, 4000, 3000).length).toBe(g.corners.length);
  });

  it('keeps the walls facing the same way, so their paint and photo tags stay', () => {
    const g = applyRoomShape(rect, 'l')?.geometry as RoomGeometry;
    // The L's south, east (lower part), north (west part) and west walls take the rectangle's ids.
    expect(g.walls.map((w) => w.id)).toEqual(['w1', 'w2', 'w5', 'w6', 'w3', 'w4']);
    expect(corners(g)).toEqual([
      [0, 0],
      [4000, 0],
      [4000, 1800],
      [2400, 1800],
      [2400, 3000],
      [0, 3000],
    ]);
  });

  it('moves doors to the wall on the same side nearest where they were', () => {
    // A door near the east end of the north wall: the L cuts that corner away, and the north wall that is left
    // (990 mm off) is nearer than the notch's north wall (1200 mm), so it goes to the east end of that one.
    const withDoors = { ...rect, openings: [door('o1', 'w3', 200), door('o2', 'w1', 1000)] };
    const result = applyRoomShape(withDoors, 'l');
    expect(result?.droppedOpeningIds).toEqual([]);
    const g = result?.geometry as RoomGeometry;
    expect(g.openings.find((o) => o.id === 'o1')).toMatchObject({ wallId: 'w3', offsetMm: 0 });
    expect(wallFrame(g, 'w3')?.from).toMatchObject({ x: 2400, y: 3000 });
    expect(g.openings.find((o) => o.id === 'o2')).toMatchObject({ wallId: 'w1', offsetMm: 1000 });
  });

  it('drops a door whose side no longer has room for it, and lists it', () => {
    const wide = { ...rect, openings: [door('o1', 'w2', 200, 2600)] };
    const result = applyRoomShape(wide, 'cut-corner');
    expect(result?.droppedOpeningIds).toEqual(['o1']);
    expect(result?.geometry.openings).toEqual([]);
  });

  it('keeps interior walls and the ceiling height', () => {
    const g = addInteriorWall({ ...rect, ceilingHeightMm: 2800 }, { x: 1000, y: 500 }, { x: 1000, y: 1500 })
      ?.geometry as RoomGeometry;
    const shaped = applyRoomShape(g, 'u')?.geometry as RoomGeometry;
    expect(shaped.interiorWalls).toEqual(g.interiorWalls);
    expect(shaped.ceilingHeightMm).toBe(2800);
  });

  it('refuses a shape the room is too small for', () => {
    const tiny = room([
      [0, 0],
      [300, 0],
      [300, 300],
      [0, 300],
    ]);
    expect(applyRoomShape(tiny, 't')).toBeNull();
  });
});

describe('doors and windows from the Build panel', () => {
  it('adds to the chosen wall when it has room', () => {
    const added = addOpeningAnywhere(rect, 'door', 'entry', 'w2');
    expect(added?.geometry.openings[0]).toMatchObject({ wallId: 'w2', style: 'entry', widthMm: 1000 });
  });

  it('adds to the wall with the most space when none is chosen or the chosen one is full', () => {
    const full = addOpening(
      room([
        [0, 0],
        [900, 0],
        [900, 3000],
        [0, 3000],
      ]),
      'w1',
      'door',
    )?.geometry as RoomGeometry;
    const added = addOpeningAnywhere(full, 'window', 'fixed', 'w1');
    expect(added?.geometry.openings[1].wallId).toBe('w2');
  });

  it('gives a garage door its own height and an archway its style', () => {
    const tall = { ...rect, ceilingHeightMm: 2700 };
    expect(addOpeningAnywhere(tall, 'door', 'garage')?.geometry.openings[0]).toMatchObject({
      widthMm: 2400,
      heightMm: 2100,
      style: 'garage',
    });
    const arch = addOpeningAnywhere(rect, 'passage', 'arch')?.geometry as RoomGeometry;
    expect(arch.openings[0]).toMatchObject({ type: 'passage', style: 'arch' });
    expect(validateGeometry(arch)).toEqual([]);
  });

  it('returns null when no wall has room', () => {
    let g = room([
      [0, 0],
      [150, 0],
      [150, 150],
      [0, 150],
    ]);
    g = { ...g, openings: g.walls.map((w, i) => ({ ...door(`o${i + 1}`, w.id, 0, 150), heightMm: 200 })) };
    expect(addOpeningAnywhere(g, 'window')).toBeNull();
  });
});

describe('styleOptions', () => {
  it("lists each type's styles with plain labels, and a plain doorway as no style", () => {
    expect(styleOptions('door').map((s) => s.label)).toEqual([
      'Room door',
      'Double door',
      'Sliding door',
      'Entry door',
      'Garage door',
    ]);
    expect(styleOptions('window').map((s) => s.value)).toEqual(['casement', 'sliding', 'fixed']);
    expect(styleOptions('passage')).toEqual([
      { value: '', label: 'Plain doorway' },
      { value: 'arch', label: 'Arched doorway' },
    ]);
  });
});

describe('interiorWallOutline', () => {
  it('is a rectangle as thick as the wall, centred on its line', () => {
    const wall = { id: 'i1', from: { x: 1000, y: 0 }, to: { x: 1000, y: 2000 }, thicknessMm: 100 };
    expect(interiorWallOutline(wall)).toEqual([
      { x: 950, y: 0 },
      { x: 950, y: 2000 },
      { x: 1050, y: 2000 },
      { x: 1050, y: 0 },
    ]);
  });
});

describe('snapDrawPoint (PLAN 18.4)', () => {
  const room = buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 }, 2500);

  it('catches a room corner or an interior wall end nearby', () => {
    expect(snapDrawPoint(room, { x: 3960, y: 2950 }, null, 100)).toEqual({
      point: { x: 4000, y: 3000 },
      snapped: 'corner',
    });
    const withWall = addInteriorWall(room, { x: 1000, y: 0 }, { x: 1000, y: 1500 })?.geometry ?? room;
    expect(snapDrawPoint(withWall, { x: 1040, y: 1530 }, null, 100).point).toEqual({ x: 1000, y: 1500 });
  });

  it('lands on a wall face, or on a 10 mm grid', () => {
    expect(snapDrawPoint(room, { x: 2003, y: 60 }, null, 100)).toEqual({
      point: { x: 2003, y: 0 },
      snapped: 'wall',
    });
    expect(snapDrawPoint(room, { x: 2003, y: 1504 }, null, 100)).toEqual({
      point: { x: 2000, y: 1500 },
      snapped: 'grid',
    });
  });

  it('turns in 15 degree steps from the start, unless free', () => {
    // 1000 mm at about 3 degrees snaps flat; at 40 degrees, to 45.
    const flat = snapDrawPoint(room, { x: 2000, y: 1560 }, { x: 1000, y: 1500 }, 50);
    expect(flat.point).toEqual({ x: 2000, y: 1500 });
    const diagonal = snapDrawPoint(room, { x: 1766, y: 2143 }, { x: 1000, y: 1500 }, 50);
    expect(diagonal.point.x - 1000).toBeCloseTo(diagonal.point.y - 1500, -1);
    expect(snapDrawPoint(room, { x: 2000, y: 1640 }, { x: 1000, y: 1500 }, 50, true).point).toEqual({
      x: 2000,
      y: 1640,
    });
  });
});

describe('wallOutsideLength (ADR-132)', () => {
  it('adds the next and previous walls at convex corners and takes them off at reflex ones', () => {
    const room = buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 }, 2500);
    const south = wallFrames(room).find((f) => f.ny === -1)?.wall.id ?? '';
    expect(wallOutsideLength(room, south)).toBe(4200);
    const l = applyRoomShape(room, 'l')?.geometry ?? room;
    // w1 has two convex ends (+200); each notch wall has one convex end (+100) and one reflex end (-100).
    const lengths = wallFrames(l).map((f) => [Math.round(f.length), wallOutsideLength(l, f.wall.id)]);
    expect(lengths.slice(0, 4)).toEqual([
      [4000, 4200],
      [1800, 2000],
      [1600, 1600],
      [1200, 1200],
    ]);
    expect(wallOutsideLength(room, 'nope')).toBeNull();
  });
});
