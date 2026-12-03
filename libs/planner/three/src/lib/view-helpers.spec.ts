import { buildGeometry, roomWalls } from '@spacecraft/planner/engine';
import { PerspectiveCamera, Vector3 } from 'three';
import { MM } from './room-builder';
import {
  exportPixelRatio,
  frameCamera,
  frameRoomView,
  MAX_EXPORT_SIDE,
  splitViewports,
  wallsFacingCamera,
} from './view-helpers';

const geometry = buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 }, 2500);

/** The id of the wall whose outside faces this plan direction. */
function wallFacing(x: number, y: number): string {
  const wall = roomWalls(geometry).find(
    (w) => Math.abs(w.outward.x - x) < 1e-6 && Math.abs(w.outward.y - y) < 1e-6,
  );
  if (!wall) throw new Error(`No wall facing ${x},${y}`);
  return wall.id;
}

describe('wallsFacingCamera', () => {
  it('hides the walls an orbit camera looks through, and only those', () => {
    // Plan +x is scene +x; plan +y is scene -z. A camera beyond the east wall and south of the room:
    const camera = new Vector3(9000 * MM, 3, 2000 * MM);

    const hidden = wallsFacingCamera(geometry, camera);

    expect([...hidden].sort()).toEqual([wallFacing(1, 0), wallFacing(0, -1)].sort());
  });

  it('hides nothing from inside the room', () => {
    const inside = new Vector3(2000 * MM, 1.6, -1500 * MM);
    expect(wallsFacingCamera(geometry, inside).size).toBe(0);
  });
});

describe('frameRoomView', () => {
  it('backs off further for a narrow view, so the room still fits', () => {
    const wide = frameRoomView(geometry, 55, 16 / 9);
    const narrow = frameRoomView(geometry, 55, 9 / 16);

    expect(wide.target.equals(narrow.target)).toBe(true);
    expect(narrow.position.distanceTo(narrow.target)).toBeGreaterThan(wide.position.distanceTo(wide.target));
    expect(wide.position.y).toBeGreaterThan(wide.target.y);
  });

  it('aims a free camera at the room', () => {
    const camera = new PerspectiveCamera(50, 1.6, 0.05, 200);

    const target = frameCamera(camera, geometry);

    const looking = camera.getWorldDirection(new Vector3());
    const towards = target.clone().sub(camera.position).normalize();
    expect(looking.dot(towards)).toBeCloseTo(1, 5);
  });
});

describe('splitViewports', () => {
  it('puts designs side by side on a landscape view and stacks them on a portrait one', () => {
    expect(splitViewports(1000, 600)).toEqual([
      { x: 0, y: 0, width: 499, height: 600 },
      { x: 501, y: 0, width: 499, height: 600 },
    ]);
    expect(splitViewports(390, 700)).toEqual([
      { x: 0, y: 0, width: 390, height: 349 },
      { x: 0, y: 351, width: 390, height: 349 },
    ]);
  });
});

describe('exportPixelRatio', () => {
  it('scales the view and never exceeds the largest safe image', () => {
    expect(exportPixelRatio(1200, 800, 2)).toBe(2);
    expect(exportPixelRatio(3000, 1000, 2) * 3000).toBeCloseTo(MAX_EXPORT_SIDE);
  });
});
