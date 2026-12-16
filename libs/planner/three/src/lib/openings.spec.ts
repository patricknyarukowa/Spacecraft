import type { RoomGeometry } from '@spacecraft/shared/models';
import { Box3, Mesh, MeshStandardMaterial, type Object3D } from 'three';
import { Backdrop, BACKDROP_RADIUS } from './backdrop';
import {
  archProfile,
  buildOpening,
  OPENING_PART,
  OPENING_SIZES,
  openingHole,
  openingMaterials,
} from './openings';

type Opening = RoomGeometry['openings'][number];

const wall = { lengthMm: 4000, thicknessMm: 100, ceilingMm: 2500 };
const materials = openingMaterials();

const door = (extra: Partial<Opening> = {}): Opening => ({
  id: 'd1',
  wallId: 'w1',
  type: 'door',
  offsetMm: 1000,
  widthMm: 900,
  heightMm: 2040,
  sillMm: 0,
  door: { hinge: 'left', swing: 'in' },
  ...extra,
});

const windowOf = (extra: Partial<Opening> = {}): Opening => ({
  id: 'o1',
  wallId: 'w1',
  type: 'window',
  offsetMm: 1000,
  widthMm: 1200,
  heightMm: 1200,
  sillMm: 900,
  ...extra,
});

/** Bounds in mm, rounded, so expectations read like the plan. */
function bounds(object: Object3D): { min: number[]; max: number[] } {
  object.updateMatrixWorld(true);
  const box = new Box3().setFromObject(object);
  const mm = (v: number) => Math.round(v * 1000) + 0;
  return {
    min: [mm(box.min.x), mm(box.min.y), mm(box.min.z)],
    max: [mm(box.max.x), mm(box.max.y), mm(box.max.z)],
  };
}

function named(group: Object3D, name: string): Object3D[] {
  const found: Object3D[] = [];
  group.traverse((o) => {
    if (o.name === name) found.push(o);
  });
  return found;
}

describe('buildOpening (ADR-123)', () => {
  it('hangs a single door at its hinge, ajar into the room', () => {
    const group = buildOpening(door(), wall, materials);
    const leaf = group.getObjectByName(OPENING_PART.leaf('d1', 1));
    expect(leaf).toBeDefined();
    expect(leaf?.position.x).toBeCloseTo((1000 + OPENING_SIZES.lining) / 1000);
    expect(leaf?.rotation.y).toBeCloseTo((20 * Math.PI) / 180);
    // The free edge swings into the room (negative z): 860 mm leaf x sin 20° is about 294 mm.
    const b = bounds(leaf as Object3D);
    expect(b.min[2]).toBeLessThan(-280);
    expect(b.min[0]).toBeGreaterThanOrEqual(1000);
    expect(group.getObjectByName(OPENING_PART.leaf('d1', 2))).toBeUndefined();
    expect(group.getObjectByName(OPENING_PART.glass('d1'))).toBeUndefined();
  });

  it('mirrors the leaf for a right hinge and an outward swing', () => {
    const right = buildOpening(door({ door: { hinge: 'right', swing: 'in' } }), wall, materials);
    const out = buildOpening(door({ door: { hinge: 'left', swing: 'out' } }), wall, materials);

    const rightLeaf = right.getObjectByName(OPENING_PART.leaf('d1', 1)) as Object3D;
    expect(rightLeaf.position.x).toBeCloseTo((1900 - OPENING_SIZES.lining) / 1000);
    expect(bounds(rightLeaf).min[2]).toBeLessThan(-280);
    expect(bounds(rightLeaf).max[0]).toBeLessThanOrEqual(1900);

    const outLeaf = out.getObjectByName(OPENING_PART.leaf('d1', 1)) as Object3D;
    expect(bounds(outLeaf).max[2]).toBeGreaterThan(100 + 280);
    expect(bounds(outLeaf).min[2]).toBeGreaterThanOrEqual(0);
  });

  it('gives a double door two half leaves opening from each jamb', () => {
    const group = buildOpening(door({ style: 'double', widthMm: 1600 }), wall, materials);
    const one = group.getObjectByName(OPENING_PART.leaf('d1', 1)) as Object3D;
    const two = group.getObjectByName(OPENING_PART.leaf('d1', 2)) as Object3D;

    expect(one.position.x).toBeCloseTo(1.02);
    expect(two.position.x).toBeCloseTo(2.58);
    expect(one.rotation.y).toBeCloseTo(-two.rotation.y);
    expect(bounds(one).min[2]).toBeLessThan(0);
    expect(bounds(two).min[2]).toBeLessThan(0);
  });

  it('slides a sliding door along the room side towards its hinge side, on a track', () => {
    const group = buildOpening(door({ style: 'sliding' }), wall, materials);
    const panel = bounds(group.getObjectByName(OPENING_PART.leaf('d1', 1)) as Object3D);

    expect(panel.min[0]).toBe(1000 - 405);
    expect(panel.max[2]).toBeLessThanOrEqual(0);
    expect(panel.max[2]).toBeGreaterThan(-100);

    const atStart = buildOpening(door({ style: 'sliding', offsetMm: 0 }), wall, materials);
    expect(bounds(atStart.getObjectByName(OPENING_PART.leaf('d1', 1)) as Object3D).min[0]).toBe(0);
  });

  it('lines a passage without a leaf or an architrave', () => {
    const passage: Opening = {
      id: 'p1',
      wallId: 'w1',
      type: 'passage',
      offsetMm: 0,
      widthMm: 1200,
      heightMm: 2100,
      sillMm: 0,
    };
    const group = buildOpening(passage, wall, materials);

    expect(group.getObjectByName(OPENING_PART.leaf('p1', 1))).toBeUndefined();
    const frame = named(group, OPENING_PART.frame('p1'));
    expect(frame).toHaveLength(3);
    // Inside the hole and the wall: nothing stands proud into the room.
    expect(frame.every((f) => bounds(f).min[2] >= 0)).toBe(true);
  });

  it('lines an arched doorway with jambs to the springing line and a curved head (ADR-131)', () => {
    const arch: Opening = {
      id: 'a1',
      wallId: 'w1',
      type: 'passage',
      offsetMm: 1000,
      widthMm: 900,
      heightMm: 2100,
      sillMm: 0,
      style: 'arch',
    };
    const group = buildOpening(arch, wall, materials);
    const frame = named(group, OPENING_PART.frame('a1'));
    expect(frame).toHaveLength(3);
    const { spring, rise } = archProfile(900, 0, 2100);
    // A semicircle: the opening is tall enough for the full 450 mm rise.
    expect(rise).toBe(450);
    expect(spring).toBe(1650);
    const head = bounds(frame[2] as Object3D);
    expect(head.min).toEqual([1000, spring, 0]);
    expect(head.max).toEqual([1900, 2100, 100]);
    expect(group.getObjectByName(OPENING_PART.leaf('a1', 1))).toBeUndefined();

    // The hole follows the arch: its top is at the crown and its corners are cut.
    const points = openingHole(arch, 2500).getPoints(24);
    const ys = points.map((p) => Math.round(p.y * 1000));
    expect(Math.max(...ys)).toBe(2100);
    const atCorner = points.filter((p) => Math.round(p.x * 1000) <= 1100 && Math.round(p.y * 1000) >= 2000);
    expect(atCorner).toHaveLength(0);
    // A low wide arch rises less than half its width.
    expect(archProfile(3000, 0, 2000).rise).toBe(800);
  });

  it('gives an entry door a painted leaf with a glass light (ADR-131)', () => {
    const group = buildOpening(door({ style: 'entry', widthMm: 1000 }), wall, materials);
    const leaf = group.getObjectByName(OPENING_PART.leaf('d1', 1)) as Object3D;
    const meshes: Mesh[] = [];
    leaf.traverse((o) => {
      if (o instanceof Mesh) meshes.push(o);
    });
    expect(meshes.filter((m) => m.material === materials.entry)).toHaveLength(4);
    expect(named(leaf, OPENING_PART.glass('d1'))).toHaveLength(1);
    expect(meshes.some((m) => m.material === materials.leaf)).toBe(false);
    // It has an architrave like any hinged door.
    expect(bounds(group).min[2]).toBeLessThan(0);
  });

  it('closes a garage door in sections inside the wall, without an architrave (ADR-131)', () => {
    const group = buildOpening(door({ style: 'garage', widthMm: 2400, heightMm: 2100 }), wall, materials);
    const leaf = group.getObjectByName(OPENING_PART.leaf('d1', 1)) as Object3D;
    const sections: Mesh[] = [];
    leaf.traverse((o) => {
      if (o instanceof Mesh && o.material === materials.garage) sections.push(o);
    });
    expect(sections).toHaveLength(4);
    const panels = bounds(sections[0] as Object3D);
    expect(panels.min[2]).toBe(OPENING_SIZES.garageSetBack);
    expect(panels.max[2]).toBeLessThanOrEqual(100);
    // Only the handle stands into the room; the frame stays inside the hole.
    expect(named(group, OPENING_PART.frame('d1')).every((f) => bounds(f).min[2] >= 0)).toBe(true);
  });

  it('keeps a door architrave on the wall and under the ceiling', () => {
    const group = buildOpening(door({ offsetMm: 0, heightMm: 2480 }), wall, materials);
    const all = bounds(group);
    expect(all.min[0]).toBe(0);
    expect(all.max[1]).toBeLessThanOrEqual(2500);
  });

  it('frames windows with bars by style and clear glass', () => {
    const count = (o: Opening) => named(buildOpening(o, wall, materials), OPENING_PART.frame(o.id)).length;
    const panes = (o: Opening) => named(buildOpening(o, wall, materials), OPENING_PART.glass(o.id)).length;

    // Frame (4) + mullion + transom + sill board.
    expect(count(windowOf())).toBe(7);
    expect(count(windowOf({ widthMm: 600, heightMm: 900 }))).toBe(5);
    expect(count(windowOf({ style: 'fixed' }))).toBe(5);
    expect(panes(windowOf({ style: 'fixed' }))).toBe(1);
    // Two sashes, one behind the other, and the meeting rail.
    expect(panes(windowOf({ style: 'sliding' }))).toBe(2);
    expect(count(windowOf({ style: 'sliding' }))).toBe(6);
    // A window down to the floor has no sill board.
    expect(count(windowOf({ sillMm: 0, heightMm: 2100, style: 'fixed' }))).toBe(4);

    const glass = buildOpening(windowOf(), wall, materials).getObjectByName(OPENING_PART.glass('o1')) as Mesh;
    const material = glass.material as MeshStandardMaterial;
    expect(material.transparent).toBe(true);
    expect(material.opacity).toBeLessThanOrEqual(0.15);
    expect(material.depthWrite).toBe(false);
    expect(bounds(glass).min[2]).toBe(50);
  });

  it('puts a sill board into the room under the window', () => {
    const group = buildOpening(windowOf(), wall, materials);
    const all = bounds(group);
    expect(all.min[2]).toBe(-OPENING_SIZES.sillDepth);
    expect(all.min[1]).toBe(900 - OPENING_SIZES.sillThickness);
  });
});

describe('Backdrop', () => {
  it('is a sky above and ground below, hidden until the walkthrough, tinted for the evening', () => {
    const backdrop = new Backdrop();
    const colours = backdrop.mesh.geometry.getAttribute('color');
    const position = backdrop.mesh.geometry.getAttribute('position');
    let top = 0;
    let bottom = 0;
    for (let i = 0; i < position.count; i++) {
      if (position.getY(i) > BACKDROP_RADIUS * 0.99) top = i;
      if (position.getY(i) < -BACKDROP_RADIUS * 0.99) bottom = i;
    }
    // Blue sky overhead, warm ground underfoot.
    expect(colours.getZ(top)).toBeGreaterThan(colours.getX(top));
    expect(colours.getX(bottom)).toBeGreaterThan(colours.getZ(bottom));
    expect(backdrop.mesh.visible).toBe(false);

    backdrop.setMode('evening');
    expect(backdrop.mesh.material.color.getHexString()).toBe('4a4038');
    const dispose = vi.spyOn(backdrop.mesh.geometry, 'dispose');
    backdrop.dispose();
    expect(dispose).toHaveBeenCalled();
  });
});
