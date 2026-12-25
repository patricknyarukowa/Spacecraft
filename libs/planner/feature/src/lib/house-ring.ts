import {
  LucideAppWindow,
  LucideBrickWall,
  LucideCopy,
  LucideDoorOpen,
  LucideLock,
  LucideLockOpen,
  LucidePaintRoller,
  LucideRotateCw,
  LucideScaling,
  LucideTrash2,
  LucideX,
} from '@lucide/angular';
import {
  findGardenElement,
  footprintCorners,
  GARDEN,
  type HouseDocument,
  interiorWall,
  itemFootprint,
  isOpenWall,
  openingLabel,
  openingName,
  placedPolygon,
  roofOutline,
  stairPlan,
  toHouse,
  poolOutline,
  wallFrame,
} from '@spacecraft/planner/engine';
import type { CatalogueItemResponse, SceneItem } from '@spacecraft/shared/models';
import type { HouseEditorSelection } from './house-editor.store';
import type { RingAction, RingPoint, RingShape } from './selection-ring';

/**
 * The action ring in the house editor (ADR-133 over the house, PLAN section 20.1): what the selected item, room,
 * wall, door, stair, roof or garden element offers, where it is in the house, and its name.
 */

/** A selected item: in a room's scene, or in the garden (room id `GARDEN`, placed in house coordinates). */
function selectedItem(doc: HouseDocument, roomId: string, itemId: string): SceneItem | undefined {
  const items = roomId === GARDEN ? doc.garden.items : doc.scenes[roomId]?.items;
  return items?.find((i) => i.id === itemId);
}

const GARDEN_NAMES = {
  surfaces: 'the surface',
  paths: 'the path',
  fences: 'the fence',
  pools: 'the pool',
} as const;

/** The selection's outline in house millimetres, `h` above its floor. Null when it is gone. */
export function houseRingPoints(selection: HouseEditorSelection, doc: HouseDocument): RingPoint[] | null {
  const roomOf = (id: string) => doc.rooms.find((r) => r.id === id);
  switch (selection.kind) {
    case 'item': {
      const room = roomOf(selection.roomId);
      const item = selectedItem(doc, selection.roomId, selection.itemId);
      if (!item || (!room && selection.roomId !== GARDEN)) return null;
      const base = item.position.elevationMm;
      return footprintCorners(itemFootprint(item)).flatMap((c) => {
        const p = room ? toHouse(room, c) : c;
        return [
          { x: p.x, y: p.y, h: base },
          { x: p.x, y: p.y, h: base + item.dimensionsMm.h },
        ];
      });
    }
    case 'room': {
      const room = roomOf(selection.roomId);
      return room ? placedPolygon(room).map((p) => ({ ...p, h: 0 })) : null;
    }
    case 'wall':
    case 'opening': {
      const room = roomOf(selection.roomId);
      if (!room) return null;
      const opening =
        selection.kind === 'opening'
          ? room.geometry.openings.find((o) => o.id === selection.openingId)
          : undefined;
      const wallId = selection.kind === 'wall' ? selection.wallId : opening?.wallId;
      const inside = wallId ? interiorWall(room.geometry, wallId) : undefined;
      if (inside) {
        const middle = toHouse(room, {
          x: (inside.from.x + inside.to.x) / 2,
          y: (inside.from.y + inside.to.y) / 2,
        });
        return [
          { ...middle, h: 0 },
          { ...middle, h: room.geometry.ceilingHeightMm },
        ];
      }
      const frame = wallId ? wallFrame(room.geometry, wallId) : undefined;
      if (!frame) return null;
      const along = opening ? opening.offsetMm + opening.widthMm / 2 : frame.length / 2;
      const middle = toHouse(room, {
        x: frame.from.x + frame.ux * along,
        y: frame.from.y + frame.uy * along,
      });
      if (opening && isOpenWall(room.geometry, opening)) return [{ ...middle, h: 0 }];
      const top = opening ? opening.sillMm + opening.heightMm : room.geometry.ceilingHeightMm;
      return [
        { ...middle, h: 0 },
        { ...middle, h: top },
      ];
    }
    case 'stair': {
      const stair = doc.layout.stairs.find((s) => s.id === selection.stairId);
      const floor = doc.layout.floors.find((f) => f.level === stair?.level);
      if (!stair || !floor) return null;
      return stairPlan(stair, floor.heightMm).footprint.map((p) => ({ ...p, h: 0 }));
    }
    case 'roof': {
      const roof = doc.layout.roofs.find((r) => r.id === selection.roofId);
      const floor = doc.layout.floors.find((f) => f.level === roof?.level);
      if (!roof || !floor) return null;
      return roofOutline(roof).map((p) => ({ ...p, h: floor.heightMm }));
    }
    case 'plot':
      return doc.layout.plot ? doc.layout.plot.outline.map((p) => ({ x: p.x, y: p.y, h: 0 })) : null;
    case 'height': {
      const point = doc.layout.plot?.ground.points.find((p) => p.id === selection.id);
      return point ? [{ x: point.x, y: point.y, h: 0 }] : null;
    }
    case 'garden': {
      const found = findGardenElement(doc.garden, selection.id);
      if (!found) return null;
      const e = found.element;
      const outline =
        'outline' in e && found.kind === 'surfaces' ? e.outline : 'points' in e ? e.points : null;
      const points = found.kind === 'pools' ? poolOutline(e as Parameters<typeof poolOutline>[0]) : outline;
      return points ? points.map((p) => ({ x: p.x, y: p.y, h: 0 })) : null;
    }
  }
}

/** All round an item, a room, a stair or a roof; an arc above a wall or a door. */
export const houseRingShape = (selection: HouseEditorSelection): RingShape =>
  selection.kind === 'wall' || selection.kind === 'opening' ? 'arc' : 'ring';

/** The ring's buttons for the selection; the ids are the room planner's where they mean the same. */
export function houseRingActions(selection: HouseEditorSelection, doc: HouseDocument): RingAction[] {
  const close: RingAction = { id: 'close', label: 'Close', icon: LucideX };
  switch (selection.kind) {
    case 'item': {
      const item = selectedItem(doc, selection.roomId, selection.itemId);
      return [
        { id: 'rotate', label: 'Turn 15 degrees', icon: LucideRotateCw },
        { id: 'duplicate', label: 'Duplicate', icon: LucideCopy },
        item?.locked
          ? { id: 'lock', label: 'Unlock', icon: LucideLockOpen, pressed: true }
          : { id: 'lock', label: 'Lock in place', icon: LucideLock, pressed: false },
        { id: 'delete', label: 'Delete', icon: LucideTrash2, danger: true },
        close,
      ];
    }
    case 'room':
      return [
        { id: 'rotate', label: 'Turn the room 90 degrees', icon: LucideRotateCw },
        { id: 'size', label: 'Size and shape', icon: LucideScaling },
        { id: 'paint', label: 'Paint the room', icon: LucidePaintRoller },
        { id: 'delete', label: 'Delete the room', icon: LucideTrash2, danger: true },
        close,
      ];
    case 'wall': {
      const room = doc.rooms.find((r) => r.id === selection.roomId);
      if (room && interiorWall(room.geometry, selection.wallId)) {
        return [
          { id: 'paint', label: 'Paint this wall', icon: LucidePaintRoller },
          { id: 'delete', label: 'Remove wall', icon: LucideTrash2, danger: true },
          close,
        ];
      }
      return [
        { id: 'paint', label: 'Paint this wall', icon: LucidePaintRoller },
        { id: 'add-door', label: 'Add a door', icon: LucideDoorOpen },
        { id: 'add-window', label: 'Add a window', icon: LucideAppWindow },
        { id: 'delete', label: 'Remove wall', icon: LucideTrash2, danger: true },
        close,
      ];
    }
    case 'opening': {
      const room = doc.rooms.find((r) => r.id === selection.roomId);
      const o = room?.geometry.openings.find((x) => x.id === selection.openingId);
      if (room && o && isOpenWall(room.geometry, o)) {
        return [{ id: 'delete', label: 'Put the wall back', icon: LucideBrickWall }, close];
      }
      const name = o ? openingName(o).toLowerCase() : 'opening';
      return [{ id: 'delete', label: `Remove ${name}`, icon: LucideTrash2, danger: true }, close];
    }
    case 'stair':
      return [
        { id: 'rotate', label: 'Turn the stair 90 degrees', icon: LucideRotateCw },
        { id: 'delete', label: 'Delete the stair', icon: LucideTrash2, danger: true },
        close,
      ];
    case 'roof':
      return [
        { id: 'rotate', label: 'Turn the roof 90 degrees', icon: LucideRotateCw },
        { id: 'delete', label: 'Delete the roof', icon: LucideTrash2, danger: true },
        close,
      ];
    case 'plot':
      return [close];
    case 'height':
      return [{ id: 'delete', label: 'Remove the height point', icon: LucideTrash2, danger: true }, close];
    case 'garden':
      return [
        {
          id: 'delete',
          label: `Delete ${GARDEN_NAMES[selection.gardenKind]}`,
          icon: LucideTrash2,
          danger: true,
        },
        close,
      ];
  }
}

/** "Actions for Sofa", "Actions for Kitchen", "Actions for wall 2 of Kitchen" and so on. */
export function houseRingName(
  selection: HouseEditorSelection,
  doc: HouseDocument,
  catalogue: ReadonlyMap<string, CatalogueItemResponse>,
): string {
  const room = 'roomId' in selection ? doc.rooms.find((r) => r.id === selection.roomId) : undefined;
  switch (selection.kind) {
    case 'item': {
      const item = selectedItem(doc, selection.roomId, selection.itemId);
      return item?.label ?? (item ? catalogue.get(item.catalogueItemId)?.name : undefined) ?? 'the item';
    }
    case 'room':
      return room?.name ?? 'the room';
    case 'wall': {
      const inside = room?.geometry.interiorWalls?.findIndex((w) => w.id === selection.wallId) ?? -1;
      if (inside >= 0) return `inside wall ${inside + 1} of ${room?.name}`;
      const n = (room?.geometry.walls.findIndex((w) => w.id === selection.wallId) ?? -1) + 1;
      return `wall ${n} of ${room?.name ?? 'the room'}`;
    }
    case 'opening': {
      const o = room?.geometry.openings.find((x) => x.id === selection.openingId);
      return room && o ? `${openingLabel(room.geometry, o).toLowerCase()} of ${room.name}` : 'the opening';
    }
    case 'stair':
      return 'the stair';
    case 'roof':
      return 'the roof';
    case 'garden':
      return GARDEN_NAMES[selection.gardenKind];
    case 'plot':
      return 'the plot';
    case 'height':
      return 'the height point';
  }
}
