import {
  Box3,
  Mesh,
  MeshStandardMaterial,
  Texture,
  Vector3,
  type BufferGeometry,
  type Object3D,
} from 'three';
import { addInteriorWall, addOpening, buildGeometry } from '@spacecraft/planner/engine';
import { PART, buildRoom, disposeObject, roomBounds } from './room-builder';

function mesh(group: ReturnType<typeof buildRoom>, name: string): Mesh {
  const found = group.getObjectByName(name);
  if (!(found instanceof Mesh)) throw new Error(`No mesh ${name}`);
  return found;
}

function box(geometry: BufferGeometry): Box3 {
  geometry.computeBoundingBox();
  return geometry.boundingBox ?? new Box3();
}

function close(actual: Vector3, expected: [number, number, number]): void {
  expect(actual.x).toBeCloseTo(expected[0], 4);
  expect(actual.y).toBeCloseTo(expected[1], 4);
  expect(actual.z).toBeCloseTo(expected[2], 4);
}

describe('buildRoom', () => {
  const room = buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 }, 2500);

  it('maps the plan to metres with north towards -z', () => {
    const group = buildRoom(room);
    const floor = box(mesh(group, PART.floor).geometry);
    close(floor.min, [0, 0, -3]);
    close(floor.max, [4, 0, 0]);
    expect(mesh(group, PART.ceiling).position.y).toBeCloseTo(2.5);
    const bounds = roomBounds(room);
    close(bounds.centre, [2, 1.25, -1.5]);
    close(bounds.size, [4, 2.5, 3]);
  });

  it('puts wall thickness outside the room and closes convex corners', () => {
    const group = buildRoom(room);
    // w1 runs along the south side (y = 0): its slab goes outward to z = +0.1 and past both corners.
    const south = box(mesh(group, PART.wall('w1')).geometry);
    close(south.min, [-0.1, 0, 0]);
    close(south.max, [4.1, 2.5, 0.1]);
    // The interior face stays within the room's length, just inside the slab.
    const face = box(mesh(group, PART.wallFace('w1')).geometry);
    expect(face.min.x).toBeCloseTo(0);
    expect(face.max.x).toBeCloseTo(4);
    expect(face.max.z).toBeLessThan(0);
  });

  it('does not extend walls at a reflex corner', () => {
    const shape = buildGeometry(
      { kind: 'l-shape', widthMm: 5000, depthMm: 4000, cutWidthMm: 2500, cutDepthMm: 2000 },
      2500,
    );
    const group = buildRoom(shape);
    const lengths = shape.walls.map((w) => {
      const b = box(mesh(group, PART.wall(w.id)).geometry);
      return Math.max(b.max.x - b.min.x, b.max.z - b.min.z);
    });
    // Five convex corners extend both of their walls by 100 mm; the one reflex corner extends neither.
    expect(lengths.filter((l) => l > 0).length).toBe(6);
    const total = lengths.reduce((a, b) => a + b, 0);
    expect(total).toBeCloseTo(5 + 4 + 2 + 2.5 + 2 + 2.5 + 0.1 * 10, 3);
  });

  it('cuts holes for openings and glazes windows', () => {
    const withDoor = addOpening(room, 'w1', 'door')?.geometry ?? room;
    const withWindow = addOpening(withDoor, 'w2', 'window')?.geometry ?? room;
    const plain = buildRoom(room);
    const holed = buildRoom(withWindow);
    const count = (g: ReturnType<typeof buildRoom>, name: string) =>
      mesh(g, name).geometry.getAttribute('position').count;
    expect(count(holed, PART.wall('w1'))).toBeGreaterThan(count(plain, PART.wall('w1')));
    const window = withWindow.openings.find((o) => o.type === 'window');
    expect(holed.getObjectByName(PART.glass(window?.id ?? ''))).toBeInstanceOf(Mesh);
    expect(holed.getObjectByName(PART.glass(withWindow.openings[0]?.id ?? ''))).toBeUndefined();
  });

  it("places each opening's frame, leaves and glass on its wall (ADR-123)", () => {
    const withDoor = addOpening(room, 'w1', 'door')?.geometry ?? room;
    const withWindow = addOpening(withDoor, 'w2', 'window')?.geometry ?? room;
    const group = buildRoom(withWindow);
    group.updateMatrixWorld(true);
    const [door, window] = withWindow.openings;

    // w1 is the south wall (z from 0 outward to 0.1): the door stands in it and its leaf swings north into the room.
    const doorParts = new Box3().setFromObject(
      group.getObjectByName(PART.opening(door?.id ?? '')) as Object3D,
    );
    expect(doorParts.min.z).toBeLessThan(-0.2);
    expect(doorParts.max.z).toBeCloseTo(0.1, 2);
    expect(doorParts.min.x).toBeGreaterThan(-0.07);
    expect(doorParts.max.x).toBeLessThan(4.07);
    // w2 is the east wall at x = 4: the window's glass sits in the middle of its thickness.
    const glass = new Box3().setFromObject(group.getObjectByName(PART.glass(window?.id ?? '')) as Object3D);
    expect(glass.min.x).toBeCloseTo(4.05, 3);
    expect(glass.max.x).toBeCloseTo(4.05, 3);
  });

  it('cuts an arched hole for an arched doorway (ADR-131)', () => {
    const square = addOpening(room, 'w1', 'passage')?.geometry ?? room;
    const arched = { ...square, openings: square.openings.map((o) => ({ ...o, style: 'arch' as const })) };
    const count = (g: typeof room) =>
      mesh(buildRoom(g), PART.wall('w1')).geometry.getAttribute('position').count;
    expect(count(arched)).toBeGreaterThan(count(square));
  });

  it('stands interior walls full height along their centre line (ADR-130)', () => {
    const added = addInteriorWall(room, { x: 2000, y: 0 }, { x: 2000, y: 1500 }, 100);
    expect(added).not.toBeNull();
    const group = buildRoom(added?.geometry ?? room, { wallColor: '#ff0000' });
    group.updateMatrixWorld(true);
    const wall = mesh(group, PART.interiorWall(added?.wallId ?? ''));
    const bounds = new Box3().setFromObject(wall);
    expect(bounds.min.x).toBeCloseTo(1.95, 4);
    expect(bounds.max.x).toBeCloseTo(2.05, 4);
    expect(bounds.min.z).toBeCloseTo(-1.5, 4);
    expect(bounds.max.z).toBeCloseTo(0, 4);
    expect(bounds.min.y).toBeCloseTo(0, 4);
    expect(bounds.max.y).toBeCloseTo(2.5, 4);
    expect((wall.material as MeshStandardMaterial).color.getHexString()).toBe('ff0000');
  });

  it('applies textures to interior faces with UVs spanning the wall', () => {
    const texture = new Texture();
    const group = buildRoom(room, { wallTextures: new Map([['w2', texture]]), showCeiling: false });
    const face = mesh(group, PART.wallFace('w2'));
    expect((face.material as MeshStandardMaterial).map).toBe(texture);
    const uv = face.geometry.getAttribute('uv');
    const us = Array.from({ length: uv.count }, (_, i) => uv.getX(i));
    expect(Math.min(...us)).toBeCloseTo(0);
    expect(Math.max(...us)).toBeCloseTo(1);
    expect(group.getObjectByName(PART.ceiling)).toBeUndefined();
    expect((mesh(group, PART.wallFace('w1')).material as MeshStandardMaterial).map).toBeNull();
  });

  it('disposes everything except textures it is told to keep', () => {
    const kept = new Texture();
    const group = buildRoom(room, { wallTextures: new Map([['w1', kept]]) });
    const disposed = vi.spyOn(kept, 'dispose');
    const geometryDisposed = vi.spyOn(mesh(group, PART.floor).geometry, 'dispose');
    disposeObject(group, new Set([kept]));
    expect(geometryDisposed).toHaveBeenCalled();
    expect(disposed).not.toHaveBeenCalled();
    disposeObject(group);
    expect(disposed).toHaveBeenCalled();
  });
});
