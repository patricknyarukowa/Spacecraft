import type { GeometryOpening, RoomGeometry } from '@spacecraft/shared/models';
import {
  BoxGeometry,
  BufferAttribute,
  BackSide,
  Color,
  DoubleSide,
  ExtrudeGeometry,
  Group,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Path,
  Shape,
  ShapeGeometry,
  Vector2,
  Vector3,
  type Material,
  type Texture,
} from 'three';
import { openWallOf, type Point, wallFrames, type WallFrame } from '@spacecraft/planner/engine';
import { buildOpening, buildThreshold, openingHole, openingMaterials, OPENING_PART } from './openings';

/** Scene units are metres; plan (x, y) in mm maps to (x, height, -y) so north is -z and the plan reads north-up. */
export const MM = 0.001;

export interface RoomLook {
  readonly wallColor?: string;
  readonly floorColor?: string;
  readonly ceilingColor?: string;
  /** Rectified photo textures by wall id (ADR-034); they cover the wall's interior face. */
  readonly wallTextures?: ReadonlyMap<string, Texture>;
  /** Hide the ceiling so an orbit camera can look in from above. */
  readonly showCeiling?: boolean;
}

/** How a room is built when it is part of a house (ADR-142); a room on its own takes the defaults. */
export interface RoomBuildOptions {
  /** Each wall's slab (default true). A house builds its walls once per stretch instead. */
  readonly slabs?: boolean;
  /** Door and window frames, leaves and glass (default true). A house builds them with its wall pieces. */
  readonly openings?: boolean;
  /** Moves a wall's face this far into the room, where a shared wall centred on the joint takes part of it. */
  readonly faceInsetMm?: ReadonlyMap<string, number>;
  /** More holes in wall faces: a neighbour's door or window on a shared wall, in this room's wall coordinates. */
  readonly extraOpenings?: readonly GeometryOpening[];
  /** Stretches of a wall with no face, in mm along it: a neighbour's side of a shared wall was removed there. */
  readonly openStretches?: ReadonlyMap<string, readonly { readonly from: number; readonly to: number }[]>;
  /** Holes in the floor and the ceiling (stairs), on the room's own plan in mm. */
  readonly floorHoles?: readonly (readonly Point[])[];
  readonly ceilingHoles?: readonly (readonly Point[])[];
}

export const DEFAULT_LOOK = {
  wallColor: '#f2efea',
  floorColor: '#c9b79c',
  ceilingColor: '#fbfaf8',
} as const;

/** Mesh names, so tests and the planner can find parts without holding references. */
export const PART = {
  floor: 'floor',
  ceiling: 'ceiling',
  wall: (id: string) => `wall:${id}`,
  wallFace: (id: string) => `wall-face:${id}`,
  /** A free-standing wall inside the room (ADR-130): one box, painted like a wall face. */
  interiorWall: (id: string) => `interior-wall:${id}`,
  glass: OPENING_PART.glass,
  /** An opening's frame, leaves and glass (ADR-123). */
  opening: OPENING_PART.group,
} as const;

/**
 * Builds the room's 3D shell from validated geometry: an extruded slab per wall with holes for its openings,
 * extended at convex corners so the outside corners close; a separate interior face per wall for paint and photo
 * textures; each opening's frame, door leaves and glass (ADR-123); the floor and an optional ceiling. Everything the
 * group owns is released by {@link disposeObject}.
 */
export function buildRoom(
  geometry: RoomGeometry,
  look: RoomLook = {},
  options: RoomBuildOptions = {},
): Group {
  const room = new Group();
  room.name = 'room';
  const height = geometry.ceilingHeightMm * MM;
  const frames = wallFrames(geometry);
  const outline = new Shape(geometry.corners.map((c) => new Vector2(c.x * MM, c.y * MM)));

  const floor = new Mesh(
    new ShapeGeometry(withHoles(outline, options.floorHoles)),
    standard(look.floorColor ?? DEFAULT_LOOK.floorColor, 0.85),
  );
  floor.geometry.rotateX(-Math.PI / 2);
  floor.name = PART.floor;
  room.add(floor);

  if (look.showCeiling ?? true) {
    const ceilingGeometry = new ShapeGeometry(withHoles(outline, options.ceilingHoles));
    ceilingGeometry.rotateX(-Math.PI / 2);
    const ceiling = new Mesh(ceilingGeometry, standard(look.ceilingColor ?? DEFAULT_LOOK.ceilingColor, 0.95));
    (ceiling.material as MeshStandardMaterial).side = BackSide;
    ceiling.position.y = height;
    ceiling.name = PART.ceiling;
    room.add(ceiling);
  }

  const wallMaterial = standard(look.wallColor ?? DEFAULT_LOOK.wallColor, 0.9);
  const openingLook = openingMaterials();
  frames.forEach((frame, i) => {
    const previous = frames[(i - 1 + frames.length) % frames.length];
    const next = frames[(i + 1) % frames.length];
    const openings = geometry.openings.filter((o) => o.wallId === frame.wall.id);
    const borrowed = (options.extraOpenings ?? []).filter((o) => o.wallId === frame.wall.id);
    const toWorld = wallMatrix(frame);

    // A removed wall has no slab and no face, only the strip along its line.
    const removed = openWallOf(geometry, frame.wall.id);
    if (removed) {
      if (options.openings === false) return;
      const strip = buildThreshold(
        removed.id,
        { lengthMm: frame.length, innerMm: 0, outerMm: frame.wall.thicknessMm },
        openingLook,
      );
      strip.applyMatrix4(toWorld);
      room.add(strip);
      return;
    }

    // Extend into the corner only where the corner is convex; reflex corners already overlap on the outside.
    const startExtension = isConvex(previous, frame) ? previous.wall.thicknessMm * MM : 0;
    const endExtension = isConvex(frame, next) ? next.wall.thicknessMm * MM : 0;
    const length = frame.length * MM;
    const slabShape = rectangle(-startExtension, 0, length + endExtension, height);
    const holes = openings.map((o) => openingHole(o, geometry.ceilingHeightMm));
    if (options.slabs ?? true) {
      slabShape.holes.push(...holes);
      const slab = new Mesh(
        new ExtrudeGeometry(slabShape, { depth: frame.wall.thicknessMm * MM, bevelEnabled: false }),
        wallMaterial,
      );
      slab.geometry.applyMatrix4(toWorld);
      slab.name = PART.wall(frame.wall.id);
      room.add(slab);
    }

    // The interior face: same outline without the corner extensions, a hair inside the slab to avoid z-fighting.
    // In one piece, or the pieces left between the stretches a neighbour opened; paint and photos treat them as one.
    const solid = solidStretches(frame.length, options.openStretches?.get(frame.wall.id) ?? []);
    if (solid.length === 0) return;
    const inFace = [...openings, ...borrowed];
    const faceShapes = solid.map(({ from, to }) => {
      const shape = rectangle(from * MM, 0, to * MM, height);
      const mine = inFace.filter((o) => {
        const centre = o.offsetMm + o.widthMm / 2;
        return centre >= from && centre <= to;
      });
      shape.holes.push(...mine.map((o) => openingHole(o, geometry.ceilingHeightMm)));
      return shape;
    });
    const faceGeometry = new ShapeGeometry(faceShapes);
    // One group per shape would ask for one material each.
    faceGeometry.clearGroups();
    normaliseUvs(faceGeometry, length, height);
    faceGeometry.translate(0, 0, -0.0015 - (options.faceInsetMm?.get(frame.wall.id) ?? 0) * MM);
    faceGeometry.applyMatrix4(toWorld);
    const texture = look.wallTextures?.get(frame.wall.id);
    const face = new Mesh(
      faceGeometry,
      texture ? textured(texture) : standard(look.wallColor ?? DEFAULT_LOOK.wallColor, 0.9),
    );
    (face.material as MeshStandardMaterial).side = DoubleSide;
    face.name = PART.wallFace(frame.wall.id);
    room.add(face);

    for (const opening of options.openings === false ? [] : openings) {
      const parts = buildOpening(
        opening,
        { lengthMm: frame.length, thicknessMm: frame.wall.thicknessMm, ceilingMm: geometry.ceilingHeightMm },
        openingLook,
      );
      parts.applyMatrix4(toWorld);
      room.add(parts);
    }
  });

  for (const wall of geometry.interiorWalls ?? []) {
    room.add(interiorWallMesh(wall, height, look.wallColor ?? DEFAULT_LOOK.wallColor));
  }

  return room;
}

/** A full-height box along an interior wall's centre line, with its own material so it can be painted. */
function interiorWallMesh(
  wall: NonNullable<RoomGeometry['interiorWalls']>[number],
  height: number,
  colour: string,
): Mesh {
  const dx = (wall.to.x - wall.from.x) * MM;
  const dy = (wall.to.y - wall.from.y) * MM;
  const length = Math.hypot(dx, dy);
  const mesh = new Mesh(new BoxGeometry(length, height, wall.thicknessMm * MM), standard(colour, 0.9));
  mesh.position.set(((wall.from.x + wall.to.x) / 2) * MM, height / 2, (-(wall.from.y + wall.to.y) / 2) * MM);
  // Plan y is scene -z, so a wall heading anticlockwise on the plan turns the same way seen from above.
  mesh.rotation.y = Math.atan2(dy, dx);
  mesh.name = PART.interiorWall(wall.id);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** Centre and size of the room in scene units, for framing a camera. */
export function roomBounds(geometry: RoomGeometry): { centre: Vector3; size: Vector3 } {
  const xs = geometry.corners.map((c) => c.x * MM);
  const ys = geometry.corners.map((c) => c.y * MM);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const height = geometry.ceilingHeightMm * MM;
  return {
    centre: new Vector3((minX + maxX) / 2, height / 2, -(minY + maxY) / 2),
    size: new Vector3(maxX - minX, height, maxY - minY),
  };
}

/** Disposes every geometry, material and texture under `root`. Textures shared across rooms are the caller's. */
export function disposeObject(
  root: { traverse(callback: (object: unknown) => void): void },
  keep?: { has(texture: Texture): boolean },
): void {
  root.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    object.geometry.dispose();
    const materials: Material[] = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      const map = (material as MeshStandardMaterial).map;
      if (map && !keep?.has(map)) map.dispose();
      material.dispose();
    }
  });
}

/** Local wall frame -> scene: x along the wall, y up, z outward (into the wall's thickness). */
function wallMatrix(frame: WallFrame): Matrix4 {
  const along = new Vector3(frame.ux, 0, -frame.uy);
  const outward = new Vector3(frame.nx, 0, -frame.ny);
  const origin = new Vector3(frame.from.x * MM, 0, -frame.from.y * MM);
  return new Matrix4().makeBasis(along, new Vector3(0, 1, 0), outward).setPosition(origin);
}

/** For a counter-clockwise outline, a left turn from `a` into `b` is a convex corner. */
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

/** The outline with holes cut in it (plan mm), for a floor or ceiling a stair passes through. */
function withHoles(outline: Shape, holes: readonly (readonly Point[])[] | undefined): Shape {
  if (!holes?.length) return outline;
  const shape = new Shape(outline.getPoints());
  for (const hole of holes) {
    shape.holes.push(new Path(hole.map((p) => new Vector2(p.x * MM, p.y * MM))));
  }
  return shape;
}

/** What is left of a wall of this length (mm) outside its open stretches. */
function solidStretches(
  lengthMm: number,
  open: readonly { readonly from: number; readonly to: number }[],
): { from: number; to: number }[] {
  const solid: { from: number; to: number }[] = [];
  let cursor = 0;
  for (const s of [...open].sort((a, b) => a.from - b.from)) {
    if (s.from - cursor >= 1) solid.push({ from: cursor, to: s.from });
    cursor = Math.max(cursor, s.to);
  }
  if (lengthMm - cursor >= 1) solid.push({ from: cursor, to: lengthMm });
  return solid;
}

/** Shape UVs are in metres; textures should span the whole wall, so scale them to 0..1. */
function normaliseUvs(geometry: ShapeGeometry, width: number, height: number): void {
  const uv = geometry.getAttribute('uv') as BufferAttribute;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) / width, uv.getY(i) / height);
  }
  uv.needsUpdate = true;
}

function standard(color: string, roughness: number): MeshStandardMaterial {
  return new MeshStandardMaterial({ color: new Color(color), roughness, metalness: 0 });
}

function textured(texture: Texture): MeshStandardMaterial {
  return new MeshStandardMaterial({ map: texture, roughness: 0.9, metalness: 0 });
}
