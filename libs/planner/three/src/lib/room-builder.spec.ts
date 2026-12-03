import { Box3, Mesh, MeshStandardMaterial, Texture, Vector3, type BufferGeometry } from 'three';
import { addOpening, buildGeometry } from '@spacecraft/planner/engine';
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
