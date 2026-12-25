import {
  LucideAppWindow,
  LucideBrickWall,
  LucideArrowLeftRight,
  LucideCopy,
  LucideDoorOpen,
  LucideEye,
  LucideEyeOff,
  LucideGrid3x3,
  LucideHeart,
  LucideLock,
  LucideLockOpen,
  LucidePaintRoller,
  LucideRotateCw,
  LucideScaling,
  LucideTrash2,
  LucideX,
  type LucideIcon,
} from '@lucide/angular';
import {
  footprintCorners,
  itemFootprint,
  isOpenWall,
  openingLabel,
  openingName,
  roomPolygon,
  wallFrame,
} from '@spacecraft/planner/engine';
import type { CatalogueItemResponse, RoomGeometry, SceneDocument } from '@spacecraft/shared/models';

/** What the ring is around (ADR-133): a placed item, a room or inside wall, a door or window, or the floor. */
export type RingTarget =
  | { readonly kind: 'item'; readonly id: string }
  | { readonly kind: 'wall'; readonly id: string }
  | { readonly kind: 'opening'; readonly id: string }
  | { readonly kind: 'room' };

/** A point of the selection in plan millimetres (y north), `h` mm above the floor. */
export interface RingPoint {
  readonly x: number;
  readonly y: number;
  readonly h: number;
}

/** Where the views put the selection on screen: CSS pixels from the view's top-left, and the view's size. */
export interface ScreenProjection {
  readonly points: readonly { readonly x: number; readonly y: number }[];
  readonly width: number;
  readonly height: number;
  /** How far up from the view's bottom a sheet covers it (the phone's item sheet); the ring stays above it. */
  readonly covered?: number;
}

export type RingActionId =
  | 'colour'
  | 'duplicate'
  | 'rotate'
  | 'favourite'
  | 'lock'
  | 'delete'
  | 'paint'
  | 'add-door'
  | 'add-window'
  | 'hide'
  | 'flip'
  | 'floor'
  | 'walls'
  | 'size'
  | 'close';

export interface RingAction {
  readonly id: RingActionId;
  /** The button's accessible name and tooltip. */
  readonly label: string;
  readonly icon: LucideIcon;
  /** A toggle's state (favourite, lock, hide), for aria-pressed. */
  readonly pressed?: boolean;
  readonly danger?: boolean;
}

/**
 * A ring all round an item or the floor, as Planner 5D's; an arc above a wall, door or window, so the ring never
 * hides the thing it is for.
 */
export type RingShape = 'ring' | 'arc';

export interface RingContext {
  readonly geometry: RoomGeometry;
  readonly scene: SceneDocument;
  readonly catalogue: ReadonlyMap<string, CatalogueItemResponse>;
  readonly favourites: ReadonlySet<string>;
  readonly hiddenWalls: ReadonlySet<string>;
}

/** The points that outline the selection: an item's box, a wall's or opening's middle, the floor's centre. */
export function ringPoints(target: RingTarget, ctx: RingContext): RingPoint[] | null {
  const g = ctx.geometry;
  if (target.kind === 'item') {
    const item = ctx.scene.items.find((i) => i.id === target.id);
    if (!item) return null;
    const base = item.position.elevationMm;
    const top = base + item.dimensionsMm.h;
    return footprintCorners(itemFootprint(item)).flatMap((c) => [
      { x: c.x, y: c.y, h: base },
      { x: c.x, y: c.y, h: top },
    ]);
  }
  if (target.kind === 'wall') {
    const inside = (g.interiorWalls ?? []).find((w) => w.id === target.id);
    if (inside) {
      return [
        {
          x: (inside.from.x + inside.to.x) / 2,
          y: (inside.from.y + inside.to.y) / 2,
          h: g.ceilingHeightMm / 2,
        },
      ];
    }
    const frame = wallFrame(g, target.id);
    if (!frame) return null;
    return [
      {
        x: (frame.from.x + frame.to.x) / 2,
        y: (frame.from.y + frame.to.y) / 2,
        h: g.ceilingHeightMm / 2,
      },
    ];
  }
  if (target.kind === 'opening') {
    const o = g.openings.find((x) => x.id === target.id);
    const frame = o ? wallFrame(g, o.wallId) : undefined;
    if (!o || !frame) return null;
    const along = o.offsetMm + o.widthMm / 2;
    return [
      {
        x: frame.from.x + frame.ux * along,
        y: frame.from.y + frame.uy * along,
        // A removed wall is a line on the floor.
        h: isOpenWall(g, o) ? 0 : (o.sillMm ?? 0) + o.heightMm / 2,
      },
    ];
  }
  const polygon = roomPolygon(g);
  if (polygon.length === 0) return null;
  const x = polygon.reduce((s, p) => s + p.x, 0) / polygon.length;
  const y = polygon.reduce((s, p) => s + p.y, 0) / polygon.length;
  return [{ x, y, h: 0 }];
}

export function ringShape(target: RingTarget): RingShape {
  return target.kind === 'wall' || target.kind === 'opening' ? 'arc' : 'ring';
}

/** Last in every ring: closes it, leaving the selection and its side bar as they are. */
const CLOSE: RingAction = { id: 'close', label: 'Close', icon: LucideX };

/** The buttons for the selection, in clockwise order from the top, ending with Close. */
export function ringActions(target: RingTarget, ctx: RingContext): RingAction[] {
  const actions = selectionActions(target, ctx);
  return actions.length > 0 ? [...actions, CLOSE] : [];
}

function selectionActions(target: RingTarget, ctx: RingContext): RingAction[] {
  const g = ctx.geometry;
  if (target.kind === 'item') {
    const item = ctx.scene.items.find((i) => i.id === target.id);
    if (!item) return [];
    const catalogue = ctx.catalogue.get(item.catalogueItemId);
    const favourite = ctx.favourites.has(item.catalogueItemId);
    if (item.locked) {
      return [
        { id: 'lock', label: 'Unlock', icon: LucideLockOpen, pressed: true },
        { id: 'duplicate', label: 'Duplicate', icon: LucideCopy },
        {
          id: 'favourite',
          label: favourite ? 'Remove from favourites' : 'Add to favourites',
          icon: LucideHeart,
          pressed: favourite,
        },
      ];
    }
    return [
      ...((catalogue?.variants.length ?? 0) > 0
        ? [{ id: 'colour', label: 'Colour', icon: LucidePaintRoller } as const]
        : []),
      { id: 'duplicate', label: 'Duplicate', icon: LucideCopy },
      { id: 'rotate', label: 'Turn 90°', icon: LucideRotateCw },
      {
        id: 'favourite',
        label: favourite ? 'Remove from favourites' : 'Add to favourites',
        icon: LucideHeart,
        pressed: favourite,
      },
      { id: 'lock', label: 'Lock in place', icon: LucideLock, pressed: false },
      { id: 'delete', label: 'Delete', icon: LucideTrash2, danger: true },
    ];
  }
  if (target.kind === 'wall') {
    const inside = (g.interiorWalls ?? []).some((w) => w.id === target.id);
    const hidden = ctx.hiddenWalls.has(target.id);
    return [
      { id: 'paint', label: 'Paint', icon: LucidePaintRoller },
      ...(inside
        ? []
        : [
            { id: 'add-door', label: 'Add a door', icon: LucideDoorOpen } as const,
            { id: 'add-window', label: 'Add a window', icon: LucideAppWindow } as const,
          ]),
      {
        id: 'hide',
        label: hidden ? 'Show in 3D' : 'Hide in 3D',
        icon: hidden ? LucideEye : LucideEyeOff,
        pressed: hidden,
      },
      { id: 'delete', label: inside ? 'Delete wall' : 'Remove wall', icon: LucideTrash2, danger: true },
    ];
  }
  if (target.kind === 'opening') {
    const o = g.openings.find((x) => x.id === target.id);
    if (!o) return [];
    if (isOpenWall(g, o)) return [{ id: 'delete', label: 'Put the wall back', icon: LucideBrickWall }];
    const hinged = o.type === 'door' && (o.style ?? 'single') !== 'garage' && o.style !== 'double';
    return [
      ...(hinged
        ? [{ id: 'flip', label: 'Hinge on the other side', icon: LucideArrowLeftRight } as const]
        : []),
      { id: 'delete', label: `Delete ${openingName(o).toLowerCase()}`, icon: LucideTrash2, danger: true },
    ];
  }
  return [
    { id: 'floor', label: 'Floor', icon: LucideGrid3x3 },
    { id: 'walls', label: 'Paint the walls', icon: LucidePaintRoller },
    { id: 'size', label: 'Room size and shape', icon: LucideScaling },
  ];
}

/** Button size and the space between buttons, in CSS pixels. */
export const RING_BUTTON = 44;
const RING_GAP = 8;
/** How far the buttons keep from the view's edges. */
const EDGE = RING_BUTTON / 2 + 4;

export interface RingLayout {
  /** The ring's centre, and each button's centre relative to it, in CSS pixels. */
  readonly centre: { readonly x: number; readonly y: number };
  readonly buttons: readonly { readonly x: number; readonly y: number }[];
}

/**
 * Where the buttons go: evenly round a circle just outside the selection (a ring), or along an arc above a point
 * (an arc, below it when there is no room above). The ring grows so buttons never touch, shrinks to fit the view,
 * and every button is kept inside the view. Null when the selection is off screen.
 */
export function ringLayout(projection: ScreenProjection, count: number, shape: RingShape): RingLayout | null {
  const { points, width, height } = projection;
  if (points.length === 0 || count === 0) return null;
  // The part of the view a sheet leaves visible, never less than room for a small ring.
  const visible = Math.min(height, Math.max(height - (projection.covered ?? 0), 3 * RING_BUTTON + 2 * EDGE));
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const middle = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
  if (middle.x < 0 || middle.y < 0 || middle.x > width || middle.y > height) return null;
  // A selection under the sheet keeps its ring just above the sheet, in reach.
  const centre = { x: middle.x, y: Math.min(middle.y, visible - RING_BUTTON - EDGE) };

  const spacing = RING_BUTTON + RING_GAP;
  let offsets: { x: number; y: number }[];
  if (shape === 'ring') {
    const fit = Math.max(maxX - minX, maxY - minY) / 2 + RING_GAP;
    const least = (count * spacing) / (2 * Math.PI);
    const most = Math.max(least, Math.min(width, visible) / 2 - EDGE);
    const radius = Math.min(Math.max(fit, least, RING_BUTTON), most);
    offsets = Array.from({ length: count }, (_, i) => {
      const angle = -Math.PI / 2 + (i * 2 * Math.PI) / count;
      return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
    });
  } else {
    const radius = Math.max(56, (count * spacing) / Math.PI);
    const sweep = Math.min(Math.PI * 0.8, ((count - 1) * spacing) / radius);
    const below = centre.y - radius - EDGE < 0;
    offsets = Array.from({ length: count }, (_, i) => {
      const t = count === 1 ? 0 : i / (count - 1) - 0.5;
      const angle = (below ? Math.PI / 2 : -Math.PI / 2) + t * sweep * (below ? -1 : 1);
      return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
    });
  }
  const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), Math.max(lo, hi));
  const buttons = offsets.map((o) => ({
    x: clamp(centre.x + o.x, EDGE, width - EDGE) - centre.x,
    y: clamp(centre.y + o.y, EDGE, visible - EDGE) - centre.y,
  }));
  return { centre, buttons };
}

/** The selection's name for the ring's label: "Actions for Sofa", "Actions for wall 2" and so on. */
export function ringName(target: RingTarget, ctx: RingContext): string {
  const g = ctx.geometry;
  if (target.kind === 'item') {
    const item = ctx.scene.items.find((i) => i.id === target.id);
    return item?.label ?? (item ? ctx.catalogue.get(item.catalogueItemId)?.name : undefined) ?? 'the item';
  }
  if (target.kind === 'wall') {
    const outer = g.walls.findIndex((w) => w.id === target.id);
    if (outer >= 0) return `wall ${outer + 1}`;
    return `inside wall ${(g.interiorWalls ?? []).findIndex((w) => w.id === target.id) + 1}`;
  }
  if (target.kind === 'opening') {
    const o = g.openings.find((x) => x.id === target.id);
    return o ? openingLabel(g, o).toLowerCase() : 'the opening';
  }
  return 'the room';
}
