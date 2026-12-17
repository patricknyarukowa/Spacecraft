import type { RoomGeometry } from '@spacecraft/shared/models';
import { describe, expect, it } from 'vitest';
import { wallFrames } from '../geometry/edit';
import type { Point } from '../geometry/math';
import { validateGeometry } from '../geometry/validate';
import {
  closesOutline,
  draftProblems,
  emptyDraft,
  outlineProblems,
  outlineToRoom,
  outlineWallLengths,
  pixelToPlan,
  planToPixel,
  PLAN_ROTATIONS,
  roomPointOnPlan,
  scaleFromLine,
  setOutlineWallLength,
  snapTracePoint,
  tracedCorners,
  turnedSize,
  type PlanFrame,
  type TraceDraft,
} from './trace';

const rect = (x0: number, y0: number, x1: number, y1: number): Point[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];

/** Where an opening's ends are on the plan, worked out from the room's geometry and position. */
function openingEndsOnPlan(geometry: RoomGeometry, planX: number, planY: number): Point[][] {
  const frames = wallFrames(geometry);
  return geometry.openings.map((o) => {
    const f = frames.find((x) => x.wall.id === o.wallId);
    if (!f) throw new Error('no wall');
    const at = (d: number) =>
      roomPointOnPlan({ x: f.from.x + f.ux * d, y: f.from.y + f.uy * d }, planX, planY);
    return [at(o.offsetMm), at(o.offsetMm + o.widthMm)].sort((a, b) => a.x - b.x || a.y - b.y);
  });
}

describe('tracing a floor plan: scale and turning', () => {
  it('works out millimetres per pixel from a line and the length it shows', () => {
    expect(scaleFromLine({ x: 10, y: 10 }, { x: 110, y: 10 }, 3620)).toBeCloseTo(36.2);
    expect(scaleFromLine({ x: 0, y: 0 }, { x: 30, y: 40 }, 5000)).toBeCloseTo(100);
    expect(scaleFromLine({ x: 0, y: 0 }, { x: 10, y: 0 }, 3000)).toBeNull(); // too short to be accurate
    expect(scaleFromLine({ x: 0, y: 0 }, { x: 100, y: 0 }, 50)).toBeNull();
    expect(scaleFromLine({ x: 0, y: 0 }, { x: 100, y: 0 }, Number.NaN)).toBeNull();
    expect(scaleFromLine({ x: 0, y: 0 }, { x: 100, y: 0 }, 200_000)).toBeNull();
  });

  it('turns the image in quarter turns, and back', () => {
    const p = { x: 30, y: 70 };
    for (const rotation of PLAN_ROTATIONS) {
      const frame: PlanFrame = { widthPx: 400, heightPx: 300, rotation, mmPerPixel: 12.5 };
      const back = planToPixel(pixelToPlan(p, frame), frame);
      expect(back.x).toBeCloseTo(p.x);
      expect(back.y).toBeCloseTo(p.y);
      const size = turnedSize(frame);
      // The image's corners stay inside the turned image.
      for (const corner of rect(0, 0, 400, 300)) {
        const q = pixelToPlan(corner, frame);
        expect(q.x).toBeGreaterThanOrEqual(-1e-9);
        expect(q.x).toBeLessThanOrEqual(size.w * 12.5 + 1e-9);
        expect(q.y).toBeLessThanOrEqual(size.h * 12.5 + 1e-9);
      }
    }
    // A quarter turn clockwise: the top-left corner goes to the top-right.
    expect(pixelToPlan({ x: 0, y: 0 }, { widthPx: 400, heightPx: 300, rotation: 90, mmPerPixel: 1 })).toEqual(
      { x: 300, y: 0 },
    );
  });
});

describe('tracing a floor plan: drawing outlines', () => {
  it('snaps to a corner already traced first, otherwise to a 15 degree step', () => {
    const corners = [{ x: 3620, y: 0 }];
    expect(snapTracePoint({ x: 3600, y: 15 }, { x: 0, y: 0 }, corners, 50)).toEqual({
      point: { x: 3620, y: 0 },
      snappedTo: 'corner',
    });
    const angled = snapTracePoint({ x: 2000, y: 60 }, { x: 0, y: 0 }, corners, 50);
    expect(angled.snappedTo).toBe('angle');
    expect(angled.point.y).toBeCloseTo(0);
    expect(angled.point.x).toBeCloseTo(Math.hypot(2000, 60));
    const diagonal = snapTracePoint({ x: 1000, y: 1080 }, { x: 0, y: 0 }, [], 50).point;
    expect(diagonal.x).toBeCloseTo(diagonal.y); // 45 degrees
    expect(snapTracePoint({ x: 5, y: 6 }, null, [], 50)).toEqual({ point: { x: 5, y: 6 }, snappedTo: null });
  });

  it('closes an outline on its first corner once it has three', () => {
    const points = rect(0, 0, 3000, 4000).slice(0, 3);
    expect(closesOutline(points.slice(0, 2), { x: 0, y: 0 }, 50)).toBe(false);
    expect(closesOutline(points, { x: 20, y: -20 }, 50)).toBe(true);
    expect(closesOutline(points, { x: 200, y: 0 }, 50)).toBe(false);
  });

  it('says what is wrong with an outline', () => {
    expect(outlineProblems(rect(0, 0, 3000, 4000))).toEqual([]);
    expect(
      outlineProblems([
        { x: 0, y: 0 },
        { x: 1, y: 1 },
      ]),
    ).toEqual(['A room needs at least three corners.']);
    expect(
      outlineProblems([
        { x: 0, y: 0 },
        { x: 2000, y: 2000 },
        { x: 2000, y: 0 },
        { x: 0, y: 2000 },
      ]),
    ).toEqual(['The outline crosses itself.']);
    expect(
      outlineProblems([
        { x: 0, y: 0 },
        { x: 50, y: 0 },
        { x: 50, y: 3000 },
        { x: 0, y: 3000 },
      ]),
    ).toEqual(['Wall 1 is shorter than 10 cm.']);
  });

  it('sets a typed wall length and keeps the right angles, whichever way it was clicked', () => {
    for (const points of [rect(0, 0, 3000, 4000), [...rect(0, 0, 3000, 4000)].reverse()]) {
      const index = outlineWallLengths(points).indexOf(3000);
      const changed = setOutlineWallLength(points, index, 3500);
      expect(changed).not.toBeNull();
      const lengths = outlineWallLengths(changed as Point[]);
      expect(lengths[index]).toBe(3500);
      expect([...lengths].sort((a, b) => a - b)).toEqual([3500, 3500, 4000, 4000]);
    }
    expect(setOutlineWallLength(rect(0, 0, 3000, 4000), 9, 1000)).toBeNull();
  });
});

describe('tracing a floor plan: making rooms', () => {
  it('makes room geometry from 0,0 and keeps where the room sits on the plan', () => {
    // Two rooms sharing a wall on the plan (millimetres, y down).
    const a = outlineToRoom(rect(1000, 500, 4620, 4600), [], 2400);
    const b = outlineToRoom(rect(4620, 500, 7620, 4600), [], 2400);
    for (const room of [a, b]) {
      expect(room.problems).toEqual([]);
      expect(validateGeometry(room.geometry)).toEqual([]);
      expect(Math.min(...room.geometry.corners.map((c) => c.x))).toBe(0);
      expect(Math.min(...room.geometry.corners.map((c) => c.y))).toBe(0);
      expect(room.geometry.ceilingHeightMm).toBe(2400);
    }
    expect(a).toMatchObject({ planXMm: 1000, planYMm: 4600 });
    expect(b).toMatchObject({ planXMm: 4620, planYMm: 4600 });
    const xs = a.geometry.corners.map((c) => c.x);
    const ys = a.geometry.corners.map((c) => c.y);
    expect([Math.max(...xs), Math.max(...ys)]).toEqual([3620, 4100]);
    // Shared corners land on the same plan point from either room.
    const onPlan = (r: typeof a) =>
      r.geometry.corners.map((c) => roomPointOnPlan(c, r.planXMm, r.planYMm)).map((p) => `${p.x},${p.y}`);
    expect(
      onPlan(a)
        .filter((p) => onPlan(b).includes(p))
        .sort(),
    ).toEqual(['4620,4600', '4620,500']);
  });

  it('puts doors and windows where they were drawn, whichever way the room was clicked', () => {
    const clockwiseOnScreen = rect(0, 0, 4000, 3000); // y down: this runs clockwise on the screen
    const other = [clockwiseOnScreen[0], ...clockwiseOnScreen.slice(1).reverse()];
    const expected = [
      [
        { x: 1000, y: 0 },
        { x: 1800, y: 0 },
      ],
    ];
    // Wall 1 of the first order is the top edge from x 0 to 4000; in the other order it is wall 4, from x 4000 to 0.
    const first = outlineToRoom(
      clockwiseOnScreen,
      [{ wallIndex: 0, type: 'door', from: 0.25, to: 0.45 }],
      2500,
    );
    const second = outlineToRoom(other, [{ wallIndex: 3, type: 'door', from: 0.55, to: 0.75 }], 2500);
    for (const room of [first, second]) {
      expect(room.problems).toEqual([]);
      expect(openingEndsOnPlan(room.geometry, room.planXMm, room.planYMm)).toEqual(expected);
      expect(room.geometry.openings[0]).toMatchObject({ type: 'door', widthMm: 800, sillMm: 0 });
    }
    const window = outlineToRoom(
      clockwiseOnScreen,
      [{ wallIndex: 1, type: 'window', from: 0.2, to: 0.6 }],
      2500,
    );
    expect(window.geometry.openings[0]).toMatchObject({ type: 'window', widthMm: 1200, sillMm: 900 });
    expect(
      outlineToRoom(clockwiseOnScreen, [{ wallIndex: 7, type: 'door', from: 0, to: 0.2 }], 2500).problems,
    ).toEqual(['Opening 1 is not on a wall of this room.']);
  });

  it('traces from image pixels through a turned, scaled plan to a room of the right size', () => {
    const frame: PlanFrame = { widthPx: 400, heightPx: 300, rotation: 90, mmPerPixel: 10 };
    const plan = rect(10, 10, 110, 210).map((p) => pixelToPlan(p, frame));
    const room = outlineToRoom(plan, [], 2500);
    expect(room.problems).toEqual([]);
    const xs = room.geometry.corners.map((c) => c.x);
    const ys = room.geometry.corners.map((c) => c.y);
    expect([Math.max(...xs), Math.max(...ys)]).toEqual([2000, 1000]);
    expect(room).toMatchObject({ planXMm: 900, planYMm: 1100 });
  });

  it('lists the corners of other rooms for snapping', () => {
    const frame: PlanFrame = { widthPx: 400, heightPx: 300, rotation: 0, mmPerPixel: 10 };
    const draft: TraceDraft = {
      schemaVersion: 1,
      rooms: [
        { id: 'r1', name: 'Kitchen', points: rect(0, 0, 10, 10), openings: [] },
        { id: 'r2', name: 'Lounge', points: rect(10, 0, 30, 10), openings: [] },
      ],
    };
    expect(tracedCorners(draft.rooms, frame, 'r2')).toEqual(rect(0, 0, 100, 100));
  });
});

describe('tracing a floor plan: the saved draft', () => {
  const size = { widthPx: 400, heightPx: 300 };
  const good: TraceDraft = {
    schemaVersion: 1,
    rooms: [
      {
        id: 'r1',
        name: 'Kitchen',
        points: rect(10, 10, 110, 210),
        openings: [{ wallIndex: 2, type: 'door', from: 0.1, to: 0.4 }],
      },
    ],
  };

  it('accepts a good draft and an empty one', () => {
    expect(draftProblems(good, size)).toEqual([]);
    expect(draftProblems(emptyDraft(), size)).toEqual([]);
  });

  it('refuses bad ids, corners off the image, stray openings, long names and oversized drafts', () => {
    const room = good.rooms[0];
    const bad = (rooms: TraceDraft['rooms']) => draftProblems({ schemaVersion: 1, rooms }, size);
    expect(bad([{ ...room, id: 'r 1' }])).toEqual(['Room 1 has a bad id.']);
    expect(bad([room, room])).toEqual(['Room 2 has a bad id.']);
    expect(bad([{ ...room, name: ' ' }])).toEqual(['Room 1 needs a name of up to 100 characters.']);
    expect(bad([{ ...room, points: [...room.points, { x: 401, y: 5 }] }])).toEqual([
      'Room 1 has a corner outside the image.',
    ]);
    expect(bad([{ ...room, openings: [{ wallIndex: 4, type: 'door', from: 0, to: 0.5 }] }])).toEqual([
      "Room 1 has a door or window that isn't on one of its walls.",
    ]);
    expect(bad([{ ...room, openings: [{ wallIndex: 0, type: 'door', from: 0.6, to: 0.5 }] }])).toHaveLength(
      1,
    );
    expect(draftProblems({ ...good, schemaVersion: 2 }, size)).toEqual(['Unknown draft version.']);
    const many = Array.from({ length: 51 }, (_, i) => ({ ...room, id: `r${i}` }));
    expect(bad(many)).toContain('A plan can have at most 50 rooms.');
    const huge = Array.from({ length: 40 }, (_, i) => ({
      ...room,
      id: `r${i}`,
      points: Array.from({ length: 60 }, (_, j) => ({ x: 100.123456789 + j, y: 200.123456789 })),
    }));
    expect(bad(huge)).toContain('The draft is too large to save.');
  });
});
