import type { RoomGeometry, SceneFinishes } from '@spacecraft/shared/models';
import { FLOOR_MATERIALS } from '@spacecraft/planner/engine';
import { Color, DoubleSide, type Group, Mesh, MeshStandardMaterial, type Texture } from 'three';
import type { FloorTextures } from './assets';
import { materials } from './assets';
import { PART } from './room-builder';

/** Paint sheens as surface roughness (PLAN section 7.4): matte scatters light, gloss reflects the room. */
export const SHEEN_ROUGHNESS = { matte: 0.9, satin: 0.55, gloss: 0.25 } as const;

export interface FinishTextures {
  /** Rectified photo textures by wall id, for walls whose finish is `photo`. */
  readonly walls: ReadonlyMap<string, Texture>;
  /** The floor material's maps; null while they load (the floor shows a plain tone meanwhile). */
  readonly floor: FloorTextures | null;
}

/**
 * Applies a design's finishes to a room built by {@link buildRoom}: each wall face gets its paint or its photo,
 * the floor its PBR material tiled at real-world size, the ceiling its colour. Replaced materials are disposed;
 * textures belong to the asset cache and are kept.
 */
export function applyFinishes(
  room: Group,
  geometry: RoomGeometry,
  finishes: SceneFinishes,
  textures: FinishTextures,
): void {
  for (const wall of geometry.walls) {
    const face = room.getObjectByName(PART.wallFace(wall.id));
    if (!(face instanceof Mesh)) continue;
    const finish = finishes.walls[wall.id] ?? finishes.wallDefault;
    const photo = finish.kind === 'photo' ? textures.walls.get(wall.id) : undefined;
    replaceMaterial(
      face,
      new MeshStandardMaterial({
        color: photo ? new Color('#ffffff') : new Color(finish.colour),
        map: photo ?? null,
        roughness: photo ? 0.9 : (SHEEN_ROUGHNESS[finish.sheen as keyof typeof SHEEN_ROUGHNESS] ?? 0.9),
        metalness: 0,
        side: DoubleSide,
      }),
    );
  }

  // Interior walls (ADR-130) take their own finish or the default. They have no photo, so a photo finish shows its
  // colour, as a room wall without its photo does.
  for (const wall of geometry.interiorWalls ?? []) {
    const mesh = room.getObjectByName(PART.interiorWall(wall.id));
    if (!(mesh instanceof Mesh)) continue;
    const finish = finishes.walls[wall.id] ?? finishes.wallDefault;
    replaceMaterial(
      mesh,
      new MeshStandardMaterial({
        color: new Color(finish.colour),
        roughness: SHEEN_ROUGHNESS[finish.sheen as keyof typeof SHEEN_ROUGHNESS] ?? 0.9,
        metalness: 0,
      }),
    );
  }

  const floor = room.getObjectByName(PART.floor);
  if (floor instanceof Mesh) {
    replaceMaterial(
      floor,
      floorMaterial(finishes.floor.materialId, finishes.floor.rotationDeg, textures.floor),
    );
  }

  const ceiling = room.getObjectByName(PART.ceiling);
  if (ceiling instanceof Mesh) {
    const material = ceiling.material as MeshStandardMaterial;
    material.color.set(finishes.ceiling.colour);
  }
}

function floorMaterial(
  materialId: string,
  rotationDeg: number,
  maps: FloorTextures | null,
): MeshStandardMaterial {
  const spec = FLOOR_MATERIALS.find((m) => m.id === materialId) ?? FLOOR_MATERIALS[0];
  if (!maps) {
    return new MeshStandardMaterial({ color: new Color('#c9b79c'), roughness: 0.85, metalness: 0 });
  }
  // Floor UVs are plan metres (ShapeGeometry keeps shape coordinates), so a repeat of 1/size tiles at real scale.
  for (const texture of [maps.color, maps.normal, maps.roughness]) {
    texture.repeat.set(1 / spec.widthM, 1 / spec.heightM);
    texture.rotation = (rotationDeg * Math.PI) / 180;
    texture.needsUpdate = true;
  }
  return new MeshStandardMaterial({
    map: maps.color,
    normalMap: maps.normal,
    roughnessMap: maps.roughness,
    roughness: 1,
    metalness: 0,
  });
}

function replaceMaterial(mesh: Mesh, material: MeshStandardMaterial): void {
  // Textures are owned by the asset cache (or the room builder's caller), never by these materials.
  for (const old of materials(mesh)) old.dispose();
  mesh.material = material;
  mesh.receiveShadow = true;
}
