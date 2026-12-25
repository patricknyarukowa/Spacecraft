import type { GeometryOpening } from '@spacecraft/shared/models';
import {
  borrowedOpenings,
  floorElevations,
  holesIn,
  openStretchesOf,
  type HouseFinishes,
  type HouseLayout,
  type HouseRoof,
  type HouseRoom,
  type HouseStair,
  type PieceOpening,
  placedPolygon,
  type Point,
  polygonInside,
  roofFaces,
  sharedStretches,
  stairPlan,
  STAIR_RULES,
  toRoom,
  wallFrames,
  type WallFrame,
  type WallPiece,
  wallPieces,
} from '@spacecraft/planner/engine';
import {
  BoxGeometry,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  ExtrudeGeometry,
  Float32BufferAttribute,
  Group,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Shape,
  Vector2,
  Vector3,
} from 'three';
import {
  buildOpening,
  buildThreshold,
  openingHole,
  openingMaterials,
  type OpeningMaterials,
} from './openings';
import { buildRoom, DEFAULT_LOOK, MM } from './room-builder';

/**
 * The whole house in 3D (PLAN section 20, ADR-142 to ADR-144): every room placed on its floor, each stretch of wall
 * built once (a wall two rooms share is one slab, a door on it cuts both faces), stairs with the holes and railings
 * they make, and roofs with filled gable ends. Room interiors come from {@link buildRoom}, so a room's finishes and
 * furniture work as they do in the room planner; the house adds what joins the rooms.
 */

/** Everything the house is built from: the structure every version shares, and the open version's outside finishes. */
export interface HouseModel {
  readonly rooms: readonly HouseRoom[];
  readonly layout: HouseLayout;
  readonly finishes: HouseFinishes;
}

/** Names of the house's parts, so tests and the stage can find them. */
export const HOUSE_PART = {
  floor: (level: number) => `house-floor:${level}`,
  room: (id: string) => `house-room:${id}`,
  walls: (level: number) => `house-walls:${level}`,
  piece: (roomId: string, wallId: string, fromMm: number) =>
    `house-wall:${roomId}:${wallId}:${Math.round(fromMm)}`,
  /** The floor's edge above a removed wall: between its rooms' ceilings, and under what stands on it. */
  band: 'house-band',
  opening: (roomId: string, openingId: string) => `house-opening:${roomId}:${openingId}`,
  stair: (id: string) => `stair:${id}`,
  railing: (id: string) => `stair-railing:${id}`,
  roofs: 'house-roofs',
  roof: (id: string) => `roof:${id}`,
} as const;

/** Sizes in mm. */
export const HOUSE_SIZES = {
  railHeight: STAIR_RULES.railingHeightMm,
  rail: 40,
  baluster: 20,
  /** Railing posts round a stair hole are at most this far apart. */
  postSpacing: 1200,
  spiralTread: 40,
} as const;

/** What a wall piece's mesh carries, for cutting walls away in front of the camera. */
export interface WallPieceData {
  readonly roomId: string;
  readonly wallId: string;
  readonly kind: WallPiece['kind'];
  /** The room on the other side of a shared piece. */
  readonly otherRoomId: string | null;
  /** The piece's middle and outward normal, in the house (mm). */
  readonly middle: Point;
  readonly normal: Point;
}

export interface BuiltHouse {
  readonly group: Group;
  /** One group per floor, raised to its elevation. */
  readonly floors: ReadonlyMap<number, Group>;
  /** Each room's interior (floor, ceiling, wall faces, interior walls), placed and turned on its floor. */
  readonly rooms: ReadonlyMap<string, Group>;
  /** Each floor's elevation in mm. */
  readonly elevations: ReadonlyMap<number, number>;
}

export function buildHouse(model: HouseModel): BuiltHouse {
  const group = new Group();
  group.name = 'house';
  const elevations = floorElevations(model.layout.floors);
  const floors = new Map<number, Group>();
  const rooms = new Map<string, Group>();
  const outside = new MeshStandardMaterial({
    color: new Color(model.finishes.outsideWalls.colour),
    roughness: 0.9,
    metalness: 0,
  });
  // A wall between two rooms shows only its top and its door and window reveals: plain wall colour, not the outside's.
  const inside = new MeshStandardMaterial({
    color: new Color(DEFAULT_LOOK.wallColor),
    roughness: 0.9,
    metalness: 0,
  });
  const openingLook = openingMaterials();
  const stairMaterials = new Map<string, MeshStandardMaterial>();
  const stairMaterial = (colour: string) => {
    let material = stairMaterials.get(colour);
    if (!material) {
      material = new MeshStandardMaterial({ color: new Color(colour), roughness: 0.6, metalness: 0 });
      stairMaterials.set(colour, material);
    }
    return material;
  };

  for (const floor of [...model.layout.floors].sort((a, b) => a.level - b.level)) {
    const floorGroup = new Group();
    floorGroup.name = HOUSE_PART.floor(floor.level);
    floorGroup.userData = { level: floor.level };
    floorGroup.position.y = (elevations.get(floor.level) ?? 0) * MM;
    group.add(floorGroup);
    floors.set(floor.level, floorGroup);
  }

  const levels = [...floors.keys()];
  for (const level of levels) {
    const floorGroup = floors.get(level) as Group;
    const floor = model.layout.floors.find((f) => f.level === level);
    const heightMm = floor?.heightMm ?? 2600;
    const onFloor = model.rooms.filter((r) => r.floorLevel === level);
    const insets = faceInsets(onFloor);
    const borrowed = borrowedOpenings(onFloor);
    const openStretches = openStretchesOf(onFloor);
    const floorHoles = holesIn(level, model.layout.floors, model.layout.stairs);
    const ceilingHoles = holesIn(level + 1, model.layout.floors, model.layout.stairs);

    for (const room of onFloor) {
      const outline = placedPolygon(room);
      // Only holes wholly inside the room: one crossing its edge belongs to a stair the editor refuses.
      const local = (holes: Point[][]) =>
        holes.filter((h) => polygonInside(h, outline)).map((h) => h.map((p) => toRoom(room, p)));
      const interior = buildRoom(
        room.geometry,
        { showCeiling: true },
        {
          slabs: false,
          openings: false,
          faceInsetMm: insets.get(room.id),
          extraOpenings: borrowed.filter((b) => b.roomId === room.id).map((b) => b.opening),
          openStretches: openStretches.get(room.id),
          floorHoles: local(floorHoles),
          ceilingHoles: local(ceilingHoles),
        },
      );
      interior.name = HOUSE_PART.room(room.id);
      interior.userData = { roomId: room.id, level };
      interior.position.set(room.x * MM, 0, -room.y * MM);
      interior.rotation.y = (room.rotationDeg * Math.PI) / 180;
      interior.traverse((o) => {
        if (o instanceof Mesh) o.receiveShadow = true;
      });
      floorGroup.add(interior);
      rooms.set(room.id, interior);
    }

    floorGroup.add(buildWalls(onFloor, level, heightMm, { outside, inside }, openingLook));

    for (const stair of model.layout.stairs.filter((s) => s.level === level)) {
      const material = stairMaterial(stair.colour);
      floorGroup.add(buildStair(stair, heightMm, material));
      // The railing round the hole belongs to the floor above, and hides with it.
      const above = floors.get(level + 1);
      if (above) {
        above.add(buildHoleRailing(stair, heightMm, material));
      }
    }
  }

  const roofs = new Group();
  roofs.name = HOUSE_PART.roofs;
  const roofMaterial = roofLook(model.finishes);
  for (const roof of model.layout.roofs) {
    const floor = model.layout.floors.find((f) => f.level === roof.level);
    if (!floor) continue;
    roofs.add(buildRoof(roof, (elevations.get(roof.level) ?? 0) + floor.heightMm, roofMaterial, outside));
  }
  group.add(roofs);

  return { group, floors, rooms, elevations };
}

/**
 * How far each room's wall faces move into the room: a shared wall narrower than the gap's thickness is centred on
 * the joint (traced rooms drawn against each other), so each room gives up half of what the gap doesn't cover.
 */
function faceInsets(rooms: readonly HouseRoom[]): Map<string, Map<string, number>> {
  const insets = new Map<string, Map<string, number>>();
  const put = (roomId: string, wallId: string, mm: number) => {
    const forRoom = insets.get(roomId) ?? new Map<string, number>();
    forRoom.set(wallId, Math.max(forRoom.get(wallId) ?? 0, mm));
    insets.set(roomId, forRoom);
  };
  for (const s of sharedStretches(rooms)) {
    if (s.gapMm < s.thicknessMm) {
      const inset = (s.thicknessMm - s.gapMm) / 2;
      put(s.a.roomId, s.a.wallId, inset);
      put(s.b.roomId, s.b.wallId, inset);
    }
  }
  return insets;
}

/**
 * Every wall piece on a floor, outside walls in the house's outside colour and walls between rooms in plain wall colour,
 * with the doors and windows they hold.
 */
function buildWalls(
  rooms: readonly HouseRoom[],
  level: number,
  heightMm: number,
  materials: { readonly outside: MeshStandardMaterial; readonly inside: MeshStandardMaterial },
  openingLook: OpeningMaterials,
): Group {
  const walls = new Group();
  walls.name = HOUSE_PART.walls(level);
  const frames = new Map<string, WallFrame[]>(rooms.map((r) => [r.id, wallFrames(r.geometry)]));

  for (const piece of wallPieces(rooms)) {
    const length = piece.to - piece.from;
    const depth = piece.outer - piece.inner;
    if (length < 1 || depth < 1) continue;

    const along = new Vector3(piece.b.x - piece.a.x, 0, -(piece.b.y - piece.a.y)).normalize();
    const outward = new Vector3(piece.n.x, 0, -piece.n.y);

    if (piece.open) {
      const at = basis(along, outward, scenePoint(piece.a));
      const { roomId, openingId } = piece.open;
      const strip = buildThreshold(
        openingId,
        { lengthMm: length, innerMm: piece.inner, outerMm: piece.outer },
        openingLook,
      );
      strip.applyMatrix4(at);
      strip.name = HOUSE_PART.opening(roomId, openingId);
      strip.userData = { roomId, openingId };
      walls.add(strip);
      if (heightMm > piece.heightMm) {
        const band = new Mesh(
          new BoxGeometry(length * MM, (heightMm - piece.heightMm) * MM, depth * MM),
          piece.kind === 'outside' ? materials.outside : materials.inside,
        );
        band.position.set(
          (length / 2) * MM,
          ((heightMm + piece.heightMm) / 2) * MM,
          ((piece.inner + piece.outer) / 2) * MM,
        );
        band.applyMatrix4(at);
        band.name = HOUSE_PART.band;
        band.castShadow = true;
        walls.add(band);
      }
      continue;
    }

    // Outside pieces reach into convex corners, as a room's own walls do, so the outside corners close.
    let startExtension = 0;
    let endExtension = 0;
    const roomFrames = frames.get(piece.roomId) ?? [];
    const i = roomFrames.findIndex((f) => f.wall.id === piece.wallId);
    if (piece.kind === 'outside' && i >= 0) {
      const frame = roomFrames[i];
      const previous = roomFrames[(i - 1 + roomFrames.length) % roomFrames.length];
      const next = roomFrames[(i + 1) % roomFrames.length];
      if (piece.from < 1 && isConvex(previous, frame)) startExtension = previous.wall.thicknessMm;
      if (piece.to > frame.length - 1 && isConvex(frame, next)) endExtension = next.wall.thicknessMm;
    }

    const shape = rectangle(-startExtension * MM, 0, (length + endExtension) * MM, heightMm * MM);
    const openings = piece.openings
      .map((o) => clampToPiece(o, length))
      .filter((o): o is PieceOpening => o !== null);
    for (const o of openings) {
      shape.holes.push(openingHole(asOpening(o, piece.wallId, o.offsetMm), piece.heightMm));
    }
    const slab = new Mesh(
      new ExtrudeGeometry(shape, { depth: depth * MM, bevelEnabled: false }),
      piece.kind === 'outside' ? materials.outside : materials.inside,
    );
    const origin = scenePoint({
      x: piece.a.x + piece.n.x * piece.inner,
      y: piece.a.y + piece.n.y * piece.inner,
    });
    slab.geometry.applyMatrix4(basis(along, outward, origin));
    slab.name = HOUSE_PART.piece(piece.roomId, piece.wallId, piece.from);
    const data: WallPieceData = {
      roomId: piece.roomId,
      wallId: piece.wallId,
      kind: piece.kind,
      otherRoomId: piece.other?.roomId ?? null,
      middle: { x: (piece.a.x + piece.b.x) / 2, y: (piece.a.y + piece.b.y) / 2 },
      normal: piece.n,
    };
    slab.userData = data;
    slab.castShadow = true;
    slab.receiveShadow = true;
    walls.add(slab);

    for (const o of openings) {
      const parts = buildOpening(
        asOpening(o, piece.wallId, o.fromOtherSide ? 0 : o.offsetMm),
        { lengthMm: length, thicknessMm: depth, ceilingMm: piece.heightMm },
        openingLook,
      );
      if (o.fromOtherSide) {
        // Built from the owning room's side: its wall runs the other way, and its room is beyond the far face.
        const start = o.offsetMm + o.widthMm;
        const at = {
          x: piece.a.x + (piece.b.x - piece.a.x) * (start / length) + piece.n.x * piece.outer,
          y: piece.a.y + (piece.b.y - piece.a.y) * (start / length) + piece.n.y * piece.outer,
        };
        parts.applyMatrix4(basis(along.clone().negate(), outward.clone().negate(), scenePoint(at)));
      } else {
        parts.applyMatrix4(basis(along, outward, origin));
      }
      parts.name = HOUSE_PART.opening(o.roomId, o.openingId);
      parts.userData = { roomId: o.roomId, openingId: o.openingId, pieceName: slab.name };
      walls.add(parts);
    }
  }
  return walls;
}

/** The part of an opening inside its piece; null when hardly any of it is. */
function clampToPiece(o: PieceOpening, lengthMm: number): PieceOpening | null {
  const start = Math.max(0, o.offsetMm);
  const end = Math.min(lengthMm, o.offsetMm + o.widthMm);
  return end - start < 50 ? null : { ...o, offsetMm: start, widthMm: end - start };
}

function asOpening(o: PieceOpening, wallId: string, offsetMm: number): GeometryOpening {
  return {
    id: o.openingId,
    wallId,
    type: o.type,
    style: o.style,
    offsetMm,
    widthMm: o.widthMm,
    heightMm: o.heightMm,
    sillMm: o.sillMm,
    door: o.door,
  };
}

/** A stair's treads (solid flights, thin spiral treads round a column) and its handrails. */
function buildStair(stair: HouseStair, heightMm: number, material: MeshStandardMaterial): Group {
  const group = new Group();
  group.name = HOUSE_PART.stair(stair.id);
  group.userData = { stairId: stair.id, level: stair.level };
  const plan = stairPlan(stair, heightMm);
  const spiral = stair.type === 'spiral';

  for (const tread of plan.treads) {
    const bottom = spiral ? tread.topMm - HOUSE_SIZES.spiralTread : 0;
    group.add(prism(tread.outline, bottom, tread.topMm, material));
  }
  if (spiral) {
    const column = new Mesh(
      new CylinderGeometry(
        (STAIR_RULES.spiralColumnMm / 2) * MM,
        (STAIR_RULES.spiralColumnMm / 2) * MM,
        heightMm * MM,
        16,
      ),
      material,
    );
    column.position.copy(scenePoint({ x: stair.x, y: stair.y })).setY((heightMm / 2) * MM);
    column.castShadow = true;
    group.add(column);
  }

  if (stair.handrails !== 'none' && plan.treads.length > 1) {
    const centres = plan.treads.map((t) => centroid(t.outline));
    plan.treads.forEach((tread, i) => {
      const from = centres[i > 0 ? i - 1 : 0];
      const to = centres[i > 0 ? i : 1];
      const dir = unit({ x: to.x - from.x, y: to.y - from.y });
      const rise = tread.landing ? 0 : plan.rule.riserMm;
      for (const [p, q] of sideEdges(tread.outline, dir)) {
        const mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
        const side = cross(dir, { x: mid.x - centres[i].x, y: mid.y - centres[i].y }) > 0 ? 'left' : 'right';
        if (stair.handrails !== 'both' && stair.handrails !== side) continue;
        const [low, high] = dot(sub(q, p), dir) >= 0 ? [p, q] : [q, p];
        const rail = HOUSE_SIZES.railHeight;
        group.add(
          bar(
            scenePoint(low, tread.topMm + rail),
            scenePoint(high, tread.topMm + rise + rail),
            HOUSE_SIZES.rail,
            material,
          ),
          bar(
            scenePoint(low, tread.topMm),
            scenePoint(low, tread.topMm + rail),
            HOUSE_SIZES.baluster,
            material,
          ),
        );
      }
    });
  }
  return group;
}

/** The railing round a stair's hole in the floor above, on every edge but the one the stair arrives at. */
function buildHoleRailing(stair: HouseStair, heightMm: number, material: MeshStandardMaterial): Group {
  const group = new Group();
  group.name = HOUSE_PART.railing(stair.id);
  group.userData = { stairId: stair.id, level: stair.level + 1 };
  const rail = HOUSE_SIZES.railHeight;
  for (const [a, b] of stairPlan(stair, heightMm).railings) {
    group.add(bar(scenePoint(a, rail), scenePoint(b, rail), HOUSE_SIZES.rail, material));
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const posts = Math.max(1, Math.ceil(length / HOUSE_SIZES.postSpacing));
    for (let k = 0; k <= posts; k++) {
      const p = { x: a.x + ((b.x - a.x) * k) / posts, y: a.y + ((b.y - a.y) * k) / posts };
      group.add(bar(scenePoint(p, 0), scenePoint(p, rail), HOUSE_SIZES.baluster, material));
    }
  }
  return group;
}

/** A roof piece's slopes in the roof material and its gable ends in the outside colour. */
function buildRoof(
  roof: HouseRoof,
  baseMm: number,
  roofMaterial: MeshStandardMaterial,
  gableMaterial: MeshStandardMaterial,
): Group {
  const group = new Group();
  group.name = HOUSE_PART.roof(roof.id);
  group.userData = { roofId: roof.id, level: roof.level };
  for (const face of roofFaces(roof, baseMm)) {
    const positions: number[] = [];
    const [first, ...rest] = face.points;
    for (let k = 0; k < rest.length - 1; k++) {
      for (const p of [first, rest[k], rest[k + 1]]) {
        positions.push(p.x * MM, p.z * MM, -p.y * MM);
      }
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    geometry.computeVertexNormals();
    const mesh = new Mesh(geometry, face.kind === 'roof' ? roofMaterial : gableMaterial);
    mesh.name = `${HOUSE_PART.roof(roof.id)}:${face.kind}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  return group;
}

/** The roof material: its colour, with a surface that reads as tiles, metal sheet, slate or plain. */
export function roofLook(finishes: HouseFinishes): MeshStandardMaterial {
  const surface: Record<string, { roughness: number; metalness: number }> = {
    'roof-tiles': { roughness: 0.85, metalness: 0 },
    'roof-metal': { roughness: 0.4, metalness: 0.5 },
    'roof-slate': { roughness: 0.65, metalness: 0.05 },
    plain: { roughness: 0.9, metalness: 0 },
  };
  const { roughness, metalness } = surface[finishes.roof.materialId] ?? surface['plain'];
  return new MeshStandardMaterial({
    color: new Color(finishes.roof.colour),
    roughness,
    metalness,
    side: DoubleSide,
  });
}

/** A plan polygon (mm, house) as a solid from `bottomMm` to `topMm`. */
function prism(
  outline: readonly Point[],
  bottomMm: number,
  topMm: number,
  material: MeshStandardMaterial,
): Mesh {
  const shape = new Shape(outline.map((p) => new Vector2(p.x * MM, p.y * MM)));
  const geometry = new ExtrudeGeometry(shape, {
    depth: Math.max(1, topMm - bottomMm) * MM,
    bevelEnabled: false,
  });
  // Shape (x, y) extruded along z becomes scene (x, height, -y).
  geometry.rotateX(-Math.PI / 2);
  geometry.translate(0, bottomMm * MM, 0);
  const mesh = new Mesh(geometry, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** A square bar between two scene points. */
function bar(from: Vector3, to: Vector3, sizeMm: number, material: MeshStandardMaterial): Mesh {
  const direction = to.clone().sub(from);
  const length = Math.max(direction.length(), 1e-4);
  const mesh = new Mesh(new BoxGeometry(length, sizeMm * MM, sizeMm * MM), material);
  mesh.position.copy(from).add(to).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(new Vector3(1, 0, 0), direction.normalize());
  mesh.castShadow = true;
  return mesh;
}

/** The edges of a tread that run the way the stair climbs (its sides), for handrails. */
function sideEdges(outline: readonly Point[], dir: Point): Array<[Point, Point]> {
  const edges = outline.map((p, i) => [p, outline[(i + 1) % outline.length]] as [Point, Point]);
  return edges.filter(([p, q]) => Math.abs(dot(unit(sub(q, p)), dir)) > 0.7);
}

/** House plan (mm) to scene metres: north is -z. */
function scenePoint(p: Point, heightMm = 0): Vector3 {
  return new Vector3(p.x * MM, heightMm * MM, -p.y * MM);
}

/** Wall-local (x along, y up, z outward) to scene. */
function basis(along: Vector3, outward: Vector3, origin: Vector3): Matrix4 {
  return new Matrix4().makeBasis(along, new Vector3(0, 1, 0), outward).setPosition(origin);
}

function isConvex(a: WallFrame, b: WallFrame): boolean {
  return a.ux * b.uy - a.uy * b.ux > 0;
}

function rectangle(x0: number, y0: number, x1: number, y1: number): Shape {
  const shape = new Shape();
  shape.moveTo(x0, y0);
  shape.lineTo(x1, y0);
  shape.lineTo(x1, y1);
  shape.lineTo(x0, y1);
  shape.closePath();
  return shape;
}

function centroid(points: readonly Point[]): Point {
  const n = Math.max(1, points.length);
  return {
    x: points.reduce((s, p) => s + p.x, 0) / n,
    y: points.reduce((s, p) => s + p.y, 0) / n,
  };
}

const sub = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
const dot = (a: Point, b: Point): number => a.x * b.x + a.y * b.y;
const cross = (a: Point, b: Point): number => a.x * b.y - a.y * b.x;
const unit = (a: Point): Point => {
  const l = Math.hypot(a.x, a.y) || 1;
  return { x: a.x / l, y: a.y / l };
};
