import type { SceneDocument, SceneItem } from '@spacecraft/shared/models';
import { type Point, pointInPolygon } from '../geometry/math';
import { nextItemId, normaliseDegrees } from '../scene/edit';
import { placedPolygon, roomAt, toHouse, toRoom } from './place';
import type { HouseRoom } from './types';

/**
 * Furniture across rooms (PLAN section 20.3). An item belongs to the room containing the centre of its footprint;
 * dropping it in another room moves it into that room's design, its position and turn made local to the new room.
 */

/** Where an item stands in the house, and its turn in house terms. */
export function itemInHouse(
  room: HouseRoom,
  item: SceneItem,
): { readonly at: Point; readonly rotationDeg: number } {
  return {
    at: toHouse(room, item.position),
    rotationDeg: normaliseDegrees(item.rotationDeg + room.rotationDeg),
  };
}

export interface ItemMove {
  readonly scenes: Readonly<Record<string, SceneDocument>>;
  /** The room and id the item has now. */
  readonly roomId: string;
  readonly itemId: string;
}

/**
 * Puts the item at a house point. It stays in its room when the point is inside it; it moves to the room on the
 * same floor that contains the point; and null means the point is outside every room (outdoors is Phase 15).
 */
export function placeItemInHouse(
  rooms: readonly HouseRoom[],
  scenes: Readonly<Record<string, SceneDocument>>,
  fromRoomId: string,
  itemId: string,
  at: Point,
  rotationDeg: number,
): ItemMove | null {
  const from = rooms.find((r) => r.id === fromRoomId);
  const scene = scenes[fromRoomId];
  const item = scene?.items.find((i) => i.id === itemId);
  if (!from || !scene || !item) {
    return null;
  }
  const target = pointInPolygon(at, placedPolygon(from)) ? from : roomAt(rooms, from.floorLevel, at);
  if (!target || !scenes[target.id]) {
    return null;
  }
  const local = toRoom(target, at);
  const moved: SceneItem = {
    ...item,
    position: { ...item.position, x: Math.round(local.x), y: Math.round(local.y) },
    rotationDeg: normaliseDegrees(rotationDeg - target.rotationDeg),
  };
  if (target.id === from.id) {
    return {
      scenes: {
        ...scenes,
        [from.id]: { ...scene, items: scene.items.map((i) => (i.id === itemId ? moved : i)) },
      },
      roomId: from.id,
      itemId,
    };
  }
  const targetScene = scenes[target.id];
  const newId = nextItemId(targetScene);
  return {
    scenes: {
      ...scenes,
      [from.id]: { ...scene, items: scene.items.filter((i) => i.id !== itemId) },
      [target.id]: { ...targetScene, items: [...targetScene.items, { ...moved, id: newId }] },
    },
    roomId: target.id,
    itemId: newId,
  };
}
