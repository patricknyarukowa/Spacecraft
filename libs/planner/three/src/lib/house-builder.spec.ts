import { Box3, type BufferGeometry, Mesh, MeshStandardMaterial, type Object3D, Vector3 } from 'three';
import type { GeometryOpening } from '@spacecraft/shared/models';
import {
  buildGeometry,
  openWall,
  DEFAULT_HOUSE_FINISHES,
  DEFAULT_STAIR,
  type HouseLayout,
  type HouseRoom,
  type QuarterTurn,
  roofRise,
  stairPlan,
} from '@spacecraft/planner/engine';
import { buildHouse, HOUSE_PART, type HouseModel, type WallPieceData } from './house-builder';
import { DEFAULT_LOOK, PART } from './room-builder';

/** A w × d rectangle (walls w1 south, w2 east, w3 north, w4 west; 100 mm thick, 2500 ceiling) at (x, y). */
function room(
  id: string,
  w: number,
  d: number,
  x = 0,
  y = 0,
  rotationDeg: QuarterTurn = 0,
  openings: GeometryOpening[] = [],
  floorLevel = 0,
): HouseRoom {
  return {
    id,
    name: id,
    floorLevel,
    x,
    y,
    rotationDeg,
    geometry: buildGeometry({ kind: 'rectangle', widthMm: w, depthMm: d }, 2500, openings),
  };
}

const door = (wallId: string, offsetMm: number): GeometryOpening => ({
  id: 'o1',
  wallId,
  type: 'door',
  offsetMm,
  widthMm: 800,
  heightMm: 2000,
  sillMm: 0,
});

const layout = (overrides: Partial<HouseLayout> = {}): HouseLayout => ({
  schemaVersion: 1,
  floors: [{ level: 0, name: 'Ground floor', heightMm: 2800 }],
  stairs: [],
  roofs: [],
  ...overrides,
});

const model = (rooms: HouseRoom[], l: HouseLayout = layout()): HouseModel => ({
  rooms,
  layout: l,
  finishes: DEFAULT_HOUSE_FINISHES,
});

function worldBox(object: Object3D): Box3 {
  object.updateWorldMatrix(true, true);
  return new Box3().setFromObject(object);
}

/** The surface area of a mesh in square metres, in the world. */
function area(mesh: Mesh): number {
  mesh.updateWorldMatrix(true, false);
  const geometry = mesh.geometry as BufferGeometry;
  const position = geometry.getAttribute('position');
  const index = geometry.getIndex();
  const count = index ? index.count : position.count;
  const at = (i: number) =>
    new Vector3().fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(mesh.matrixWorld);
  let total = 0;
  for (let i = 0; i < count; i += 3) {
    const a = at(i);
    total +=
      at(i + 1)
        .sub(a)
        .cross(at(i + 2).sub(a))
        .length() / 2;
  }
  return total;
}

function pieces(group: Object3D): Mesh[] {
  const found: Mesh[] = [];
  group.traverse((o) => {
    if (o instanceof Mesh && o.name.startsWith('house-wall:')) found.push(o);
  });
  return found;
}

function mesh(group: Object3D, name: string): Mesh {
  const found = group.getObjectByName(name);
  if (!(found instanceof Mesh)) throw new Error(`No mesh ${name}`);
  return found;
}

describe('buildHouse', () => {
  it('places and turns each room on its floor, with north towards -z', () => {
    const house = buildHouse(model([room('a', 4000, 3000, 1000, 2000, 90)]));
    // Turned a quarter anticlockwise about (1000, 2000), the 4 × 3 m floor spans x -2000..1000 and y 2000..6000.
    const floor = worldBox(mesh(house.group, PART.floor));
    expect(floor.min.x).toBeCloseTo(-2, 4);
    expect(floor.max.x).toBeCloseTo(1, 4);
    expect(floor.min.z).toBeCloseTo(-6, 4);
    expect(floor.max.z).toBeCloseTo(-2, 4);
  });

  it('builds a wall two rooms share once, and every other stretch as an outside wall', () => {
    const house = buildHouse(model([room('a', 4000, 3000), room('b', 3000, 3000, 4100)]));
    const all = pieces(house.group);
    const shared = all.filter((m) => (m.userData as WallPieceData).kind === 'shared');
    expect(shared).toHaveLength(1);
    expect(shared[0].userData).toMatchObject({ roomId: 'a', wallId: 'w2', otherRoomId: 'b' });
    // The shared slab fills the 100 mm gap between the rooms, from floor to floor.
    const slab = worldBox(shared[0]);
    expect(slab.min.x).toBeCloseTo(4, 4);
    expect(slab.max.x).toBeCloseTo(4.1, 4);
    expect(slab.max.y).toBeCloseTo(2.8, 4);
    // a: south, north, west; b: south, east, north. The rooms' own slabs aren't built.
    expect(all).toHaveLength(7);
    // Only outside walls take the outside colour: a shared wall's top is seen from above in the cut-away.
    const colour = (m: Object3D) => ((m as Mesh).material as MeshStandardMaterial).color.getHexString();
    const outside = DEFAULT_HOUSE_FINISHES.outsideWalls.colour.slice(1).toLowerCase();
    expect(colour(shared[0])).toBe(DEFAULT_LOOK.wallColor.slice(1));
    expect(all.filter((m) => m !== shared[0]).map(colour)).toEqual(Array(6).fill(outside));
    expect(house.group.getObjectByName(PART.wall('w1'))).toBeUndefined();
  });

  it("cuts a door on a shared wall through both rooms' faces and builds its frame once", () => {
    const house = buildHouse(
      model([room('a', 4000, 3000, 0, 0, 0, [door('w2', 1000)]), room('b', 4000, 3000, 4100)]),
    );
    const doorArea = 0.8 * 2;
    const full = 3 * 2.5;
    const roomA = house.rooms.get('a') as Object3D;
    const roomB = house.rooms.get('b') as Object3D;
    expect(area(mesh(roomA, PART.wallFace('w2')))).toBeCloseTo(full - doorArea, 3);
    expect(area(mesh(roomB, PART.wallFace('w4')))).toBeCloseTo(full - doorArea, 3);
    const frames: Object3D[] = [];
    house.group.traverse((o) => {
      if (o.name === HOUSE_PART.opening('a', 'o1')) frames.push(o);
    });
    expect(frames).toHaveLength(1);
    // The frame sits in the shared slab, between x 4.0 and 4.1 apart from the architrave on a's side.
    const box = worldBox(frames[0]);
    expect(box.min.z).toBeCloseTo(-1.8 - 0.06, 2);
    expect(box.max.z).toBeCloseTo(-1 + 0.06, 2);
  });

  it("builds the other room's door from that room's side", () => {
    // b owns the door; seen from a, its architrave and leaf stand on b's side (x > 4.1).
    const house = buildHouse(
      model([room('a', 4000, 3000), room('b', 4000, 3000, 4100, 0, 0, [door('w4', 1000)])]),
    );
    const frame = house.group.getObjectByName(HOUSE_PART.opening('b', 'o1')) as Object3D;
    const box = worldBox(frame);
    expect(box.max.x).toBeGreaterThan(4.1);
    expect(box.min.x).toBeGreaterThan(3.99);
  });

  it('centres a wall on the joint of rooms traced against each other, taking half from each', () => {
    const house = buildHouse(model([room('a', 4000, 3000), room('b', 3000, 3000, 4000)]));
    const shared = pieces(house.group).find((m) => (m.userData as WallPieceData).kind === 'shared') as Mesh;
    const slab = worldBox(shared);
    expect(slab.min.x).toBeCloseTo(3.95, 4);
    expect(slab.max.x).toBeCloseTo(4.05, 4);
    // Each room's face moves in by 50 mm to the slab's face.
    const faceA = worldBox(mesh(house.rooms.get('a') as Object3D, PART.wallFace('w2')));
    const faceB = worldBox(mesh(house.rooms.get('b') as Object3D, PART.wallFace('w4')));
    expect(faceA.max.x).toBeCloseTo(3.95 - 0.0015, 4);
    expect(faceB.min.x).toBeCloseTo(4.05 + 0.0015, 4);
  });

  it('raises each floor to its elevation, with basements below ground', () => {
    const house = buildHouse(
      model(
        [
          room('a', 4000, 3000),
          room('up', 4000, 3000, 0, 0, 0, [], 1),
          room('down', 4000, 3000, 0, 0, 0, [], -1),
        ],
        layout({
          floors: [
            { level: -1, name: 'Basement', heightMm: 2600 },
            { level: 0, name: 'Ground floor', heightMm: 2800 },
            { level: 1, name: 'First floor', heightMm: 2750 },
          ],
        }),
      ),
    );
    expect(house.floors.get(-1)?.position.y).toBeCloseTo(-2.6);
    expect(house.floors.get(0)?.position.y).toBeCloseTo(0);
    expect(house.floors.get(1)?.position.y).toBeCloseTo(2.8);
    expect(worldBox(mesh(house.rooms.get('up') as Object3D, PART.floor)).min.y).toBeCloseTo(2.8);
  });

  it('builds a stair with its treads, cuts its hole in the floor above and rails it there', () => {
    const stair = { ...DEFAULT_STAIR, id: 's1', level: 0, x: 1000, y: 2500 };
    const house = buildHouse(
      model(
        [room('a', 4000, 5000), room('up', 4000, 5000, 0, 0, 0, [], 1)],
        layout({
          floors: [
            { level: 0, name: 'Ground floor', heightMm: 2800 },
            { level: 1, name: 'First floor', heightMm: 2800 },
          ],
          stairs: [stair],
        }),
      ),
    );
    const plan = stairPlan(stair, 2800);
    const group = house.group.getObjectByName(HOUSE_PART.stair('s1')) as Object3D;
    const treads = group.children.filter((o) => o instanceof Mesh && o.geometry.type === 'ExtrudeGeometry');
    expect(treads).toHaveLength(plan.treads.length);
    // The top tread stops one riser short of the floor above.
    expect(worldBox(group).max.y).toBeGreaterThan((2800 - plan.rule.riserMm) / 1000);

    const holeArea = Math.abs(
      plan.hole.reduce((s, p, i) => {
        const q = plan.hole[(i + 1) % plan.hole.length];
        return s + p.x * q.y - q.x * p.y;
      }, 0) / 2e6,
    );
    expect(holeArea).toBeGreaterThan(1);
    expect(area(mesh(house.rooms.get('up') as Object3D, PART.floor))).toBeCloseTo(20 - holeArea, 3);
    expect(area(mesh(house.rooms.get('a') as Object3D, PART.ceiling))).toBeCloseTo(20 - holeArea, 3);
    expect(area(mesh(house.rooms.get('a') as Object3D, PART.floor))).toBeCloseTo(20, 3);

    const railing = house.floors.get(1)?.getObjectByName(HOUSE_PART.railing('s1'));
    expect(railing).toBeDefined();
    expect(worldBox(railing as Object3D).max.y).toBeCloseTo(2.8 + 0.9 + 0.02, 3);
  });

  it("leaves the floor whole under a stair whose hole would cross the room's edge", () => {
    const stair = { ...DEFAULT_STAIR, id: 's1', level: 0, x: 1000, y: 1500 };
    const house = buildHouse(
      model(
        [room('a', 4000, 3000), room('up', 4000, 3000, 0, 0, 0, [], 1)],
        layout({
          floors: [
            { level: 0, name: 'Ground floor', heightMm: 2800 },
            { level: 1, name: 'First floor', heightMm: 2800 },
          ],
          stairs: [stair],
        }),
      ),
    );
    expect(area(mesh(house.rooms.get('up') as Object3D, PART.floor))).toBeCloseTo(12, 3);
  });

  it('leaves the handrails off a stair that has none', () => {
    const base = { ...DEFAULT_STAIR, id: 's1', level: 0, x: 1000, y: 2500 };
    const build = (handrails: typeof base.handrails) =>
      buildHouse(
        model(
          [room('a', 4000, 5000), room('up', 4000, 5000, 0, 0, 0, [], 1)],
          layout({
            floors: [
              { level: 0, name: 'Ground floor', heightMm: 2800 },
              { level: 1, name: 'First floor', heightMm: 2800 },
            ],
            stairs: [{ ...base, handrails }],
          }),
        ),
      ).group.getObjectByName(HOUSE_PART.stair('s1')) as Object3D;
    const none = build('none').children.length;
    const one = build('left').children.length;
    const both = build('both').children.length;
    expect(one).toBeGreaterThan(none);
    expect(both).toBe(none + 2 * (one - none));
  });

  it('puts a roof on the wall tops of its floor, with gable ends in the outside colour', () => {
    const roof = {
      id: 'r1',
      level: 0,
      type: 'gable' as const,
      x: 2000,
      y: 1500,
      widthMm: 4200,
      depthMm: 3200,
      rotationDeg: 0 as const,
      pitchDeg: 35,
      overhangMm: 300,
    };
    const house = buildHouse(model([room('a', 4000, 3000)], layout({ roofs: [roof] })));
    const group = house.group.getObjectByName(HOUSE_PART.roof('r1')) as Object3D;
    const slopes = group.children.filter((o) => o.name.endsWith(':roof'));
    const gables = group.children.filter((o) => o.name.endsWith(':gable')) as Mesh[];
    expect(slopes).toHaveLength(2);
    expect(gables).toHaveLength(2);
    expect(worldBox(group).max.y).toBeCloseTo((2800 + roofRise(roof)) / 1000, 3);
    expect((gables[0].material as MeshStandardMaterial).color.getHexString()).toBe(
      DEFAULT_HOUSE_FINISHES.outsideWalls.colour.slice(1).toLowerCase(),
    );
  });
});

describe('a removed wall in the house', () => {
  const opened = (r: HouseRoom, wallId: string): HouseRoom => ({
    ...r,
    geometry: openWall(r.geometry, wallId)?.geometry ?? r.geometry,
  });
  const names = (root: Object3D, prefix: string) => {
    const found: string[] = [];
    root.traverse((o) => {
      if (o.name.startsWith(prefix)) found.push(o.name);
    });
    return found;
  };

  it('builds nothing between the two rooms but a strip on the floor, and cuts the longer room only where they meet', () => {
    const house = buildHouse(model([room('a', 4000, 5000), opened(room('b', 4000, 3000, 4100), 'w4')]));
    // The shared stretch is gone; the longer room's other 2 m stands, with its face.
    expect(names(house.group, 'house-wall:a:w2')).toEqual([HOUSE_PART.piece('a', 'w2', 3000)]);
    const strip = house.group.getObjectByName(HOUSE_PART.opening('b', 'o1'));
    expect(strip?.userData).toMatchObject({ roomId: 'b', openingId: 'o1' });
    expect(house.rooms.get('b')?.getObjectByName(PART.wallFace('w4'))).toBeUndefined();
    const face = house.rooms.get('a')?.getObjectByName(PART.wallFace('w2')) as Mesh<BufferGeometry>;
    face.geometry.computeBoundingBox();
    const box = face.geometry.boundingBox as Box3;
    expect(box.min.z).toBeCloseTo(-5, 3);
    expect(box.max.z).toBeCloseTo(-3, 3);
    house.group.updateMatrixWorld(true);
    // The strip fills the 100 mm between the floors.
    const size = new Box3().setFromObject((strip as Object3D).children[0]);
    expect(size.min.x).toBeCloseTo(4, 3);
    expect(size.max.x).toBeCloseTo(4.1, 3);
    expect(size.max.z).toBeCloseTo(0, 3);
    expect(size.min.z).toBeCloseTo(-3, 3);
  });
});
