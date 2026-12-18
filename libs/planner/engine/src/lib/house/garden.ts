import type { SceneDocument, SceneItem } from '@spacecraft/shared/models';
import { type Point, pointInPolygon } from '../geometry/math';
import { footprintCorners, footprintsOverlap, itemFootprint } from '../scene/layout';
import { emptyScene } from '../scene/limits';
import { seededRandom } from '../wizard/random';
import { onPlot } from './plot';
import {
  type GardenFence,
  type GardenPath,
  type GardenPool,
  type GardenSurface,
  type HouseGarden,
  type HousePlot,
  OUTDOOR_LIMITS,
  type PlotPoint,
} from './types';

/** The garden (PLAN section 21.4, ADR-149): pure edits and the rules for where things lie. */

const O = OUTDOOR_LIMITS;

export type GardenKind = 'surfaces' | 'paths' | 'fences' | 'pools';
type ElementOf<K extends GardenKind> = HouseGarden[K][number];

const PREFIX: Record<GardenKind, string> = { surfaces: 'sf', paths: 'pa', fences: 'fe', pools: 'po' };

/** An id the garden doesn't use yet for an element of this kind (or a gate, prefix 'ga'). */
export function nextGardenId(garden: HouseGarden, kind: GardenKind | 'gates'): string {
  const used = new Set<string>([
    ...garden.surfaces.map((e) => e.id),
    ...garden.paths.map((e) => e.id),
    ...garden.fences.flatMap((f) => [f.id, ...f.gates.map((g) => g.id)]),
    ...garden.pools.map((e) => e.id),
  ]);
  const prefix = kind === 'gates' ? 'ga' : PREFIX[kind];
  let n = 1;
  while (used.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

/** Adds the element, or replaces the one with its id. */
export function putGardenElement<K extends GardenKind>(
  garden: HouseGarden,
  kind: K,
  element: ElementOf<K>,
): HouseGarden {
  const list = garden[kind] as readonly ElementOf<K>[];
  const next = list.some((e) => e.id === element.id)
    ? list.map((e) => (e.id === element.id ? element : e))
    : [...list, element];
  return { ...garden, [kind]: next };
}

export function removeGardenElement(garden: HouseGarden, kind: GardenKind, id: string): HouseGarden {
  return { ...garden, [kind]: (garden[kind] as readonly { id: string }[]).filter((e) => e.id !== id) };
}

export function findGardenElement(
  garden: HouseGarden,
  id: string,
): { kind: GardenKind; element: GardenSurface | GardenPath | GardenFence | GardenPool } | null {
  for (const kind of ['surfaces', 'paths', 'fences', 'pools'] as const) {
    const element = (garden[kind] as readonly (GardenSurface | GardenPath | GardenFence | GardenPool)[]).find(
      (e) => e.id === id,
    );
    if (element) return { kind, element };
  }
  return null;
}

/** Moves a whole element by (dx, dy). */
export function moveGardenElement<K extends GardenKind>(
  kind: K,
  element: ElementOf<K>,
  dx: number,
  dy: number,
): ElementOf<K> {
  const shift = (ps: readonly PlotPoint[]) =>
    ps.map((p) => ({ x: Math.round(p.x + dx), y: Math.round(p.y + dy) }));
  switch (kind) {
    case 'surfaces': {
      const e = element as GardenSurface;
      return { ...e, outline: shift(e.outline) } as ElementOf<K>;
    }
    case 'paths': {
      const e = element as GardenPath;
      return { ...e, points: shift(e.points) } as ElementOf<K>;
    }
    case 'fences': {
      const e = element as GardenFence;
      return { ...e, points: shift(e.points) } as ElementOf<K>;
    }
    default: {
      const e = element as GardenPool;
      return {
        ...e,
        x: Math.round(e.x + dx),
        y: Math.round(e.y + dy),
        outline: shift(e.outline),
      } as ElementOf<K>;
    }
  }
}

// ---- Shapes ----

/** A pool's outline in the house: its rectangle, rounded rectangle or oval, or its drawn outline. */
export function poolOutline(pool: GardenPool): Point[] {
  if (pool.shape === 'outline') {
    return pool.outline.map((p) => ({ x: p.x, y: p.y }));
  }
  const a = (pool.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const place = (x: number, y: number): Point => ({
    x: pool.x + x * cos - y * sin,
    y: pool.y + x * sin + y * cos,
  });
  const hw = pool.widthMm / 2;
  const hl = pool.lengthMm / 2;
  if (pool.shape === 'oval') {
    return Array.from({ length: 32 }, (_, i) => {
      const t = (i / 32) * Math.PI * 2;
      return place(hw * Math.cos(t), hl * Math.sin(t));
    });
  }
  if (pool.shape === 'rounded') {
    const r = Math.min(hw, hl) * 0.4;
    const corners = [
      { cx: hw - r, cy: -hl + r, from: -Math.PI / 2 },
      { cx: hw - r, cy: hl - r, from: 0 },
      { cx: -hw + r, cy: hl - r, from: Math.PI / 2 },
      { cx: -hw + r, cy: -hl + r, from: Math.PI },
    ];
    return corners.flatMap((c) =>
      Array.from({ length: 5 }, (_, i) => {
        const t = c.from + (i / 4) * (Math.PI / 2);
        return place(c.cx + r * Math.cos(t), c.cy + r * Math.sin(t));
      }),
    );
  }
  return [place(-hw, -hl), place(hw, -hl), place(hw, hl), place(-hw, hl)];
}

// ---- Items in the garden ----

/** The garden's items as a scene, so the planner's item tools (turn, resize, lock, label...) work on them too. */
export function gardenScene(garden: HouseGarden): SceneDocument {
  return { ...emptyScene(), items: [...garden.items] };
}

export function withGardenScene(garden: HouseGarden, scene: SceneDocument): HouseGarden {
  return scene.items === garden.items ? garden : { ...garden, items: scene.items };
}

/** The lowest unused garden item id (g1, g2, ...). */
export function nextGardenItemId(garden: HouseGarden): string {
  const used = new Set(garden.items.map((i) => i.id));
  let n = 1;
  while (used.has(`g${n}`)) n++;
  return `g${n}`;
}

const clampOutdoor = (v: number) => Math.round(Math.min(O.maxCoordinateMm, Math.max(-O.maxCoordinateMm, v)));

/** Adds an item to the garden at a house point; null when the garden is full. */
export function addGardenItem(
  garden: HouseGarden,
  item: Omit<SceneItem, 'id'>,
): { garden: HouseGarden; id: string } | null {
  if (garden.items.length >= O.maxGardenItems) {
    return null;
  }
  const id = nextGardenItemId(garden);
  const placed: SceneItem = {
    ...item,
    id,
    position: { ...item.position, x: clampOutdoor(item.position.x), y: clampOutdoor(item.position.y) },
  };
  return { garden: { ...garden, items: [...garden.items, placed] }, id };
}

export function moveGardenItem(
  garden: HouseGarden,
  id: string,
  at: Point,
  rotationDeg?: number,
): HouseGarden {
  return {
    ...garden,
    items: garden.items.map((i) =>
      i.id !== id || i.locked
        ? i
        : {
            ...i,
            position: { ...i.position, x: clampOutdoor(at.x), y: clampOutdoor(at.y) },
            rotationDeg:
              rotationDeg === undefined ? i.rotationDeg : ((Math.round(rotationDeg) % 360) + 360) % 360,
          },
    ),
  };
}

// ---- Rocky areas ----

/** A seed from the outline's corners. */
export const outlineSeed = (outline: readonly Point[]): number =>
  outline.reduce((h, p) => Math.imul(h ^ Math.round(p.x), 16777619) ^ Math.round(p.y), 2166136261) >>> 0;

export interface RockModel {
  readonly catalogueItemId: string;
  readonly widthMm: number;
  readonly depthMm: number;
  readonly heightMm: number;
  readonly minScale: number;
  readonly maxScale: number;
}

/**
 * Rocks scattered over an outline (a "Rocky area", PLAN section 21.3): about one per `spacingMm` square, each a
 * model from `rocks` at a size and turn picked with the outline's seed. Positions stay inside the outline.
 */
export function scatterRocks(
  outline: readonly Point[],
  rocks: readonly RockModel[],
  spacingMm = 1500,
  limit = 60,
): Omit<SceneItem, 'id'>[] {
  if (rocks.length === 0 || outline.length < 3) {
    return [];
  }
  const random = seededRandom(outlineSeed(outline));
  const xs = outline.map((p) => p.x);
  const ys = outline.map((p) => p.y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const placed: Omit<SceneItem, 'id'>[] = [];
  for (let y = minY + spacingMm / 2; y < Math.max(...ys) && placed.length < limit; y += spacingMm) {
    for (let x = minX + spacingMm / 2; x < Math.max(...xs) && placed.length < limit; x += spacingMm) {
      const at = { x: x + (random() - 0.5) * spacingMm * 0.8, y: y + (random() - 0.5) * spacingMm * 0.8 };
      const rock = rocks[Math.floor(random() * rocks.length)];
      const scale = rock.minScale + random() * (rock.maxScale - rock.minScale);
      const turn = Math.floor(random() * 360);
      if (!pointInPolygon(at, outline)) continue;
      placed.push({
        catalogueItemId: rock.catalogueItemId,
        variant: null,
        position: { x: Math.round(at.x), y: Math.round(at.y), elevationMm: 0 },
        rotationDeg: turn,
        dimensionsMm: {
          w: Math.round(rock.widthMm * scale),
          d: Math.round(rock.depthMm * scale),
          h: Math.round(rock.heightMm * scale),
        },
        locked: false,
      });
    }
  }
  return placed;
}

// ---- Warnings: what the editor outlines in red (never refused) ----

/** Garden things to outline in red: items that overlap, items in a pool, and anything past the plot. */
export function gardenWarnings(
  garden: HouseGarden,
  plot: HousePlot | null | undefined,
  isPoolItem: (catalogueItemId: string) => boolean = () => false,
): Set<string> {
  const warned = new Set<string>();
  const pools = garden.pools.map(poolOutline);
  const footprints = garden.items.map((i) => ({ item: i, f: itemFootprint(i) }));
  for (let a = 0; a < footprints.length; a++) {
    const { item, f } = footprints[a];
    if (footprintCorners(f).some((p) => !onPlot(plot, p))) warned.add(item.id);
    if (!isPoolItem(item.catalogueItemId) && pools.some((pool) => pointInPolygon(f.centre, pool)))
      warned.add(item.id);
    for (let b = a + 1; b < footprints.length; b++) {
      // Things on the ground (not hung up) that overlap: a rock under a tree's canopy is fine, two sofas aren't.
      if (
        item.position.elevationMm === 0 &&
        footprints[b].item.position.elevationMm === 0 &&
        footprintsOverlap(f, footprints[b].f)
      ) {
        warned.add(item.id);
        warned.add(footprints[b].item.id);
      }
    }
  }
  const past = (points: readonly Point[]) => points.some((p) => !onPlot(plot, p));
  for (const s of garden.surfaces) if (past(s.outline)) warned.add(s.id);
  for (const p of garden.paths) if (past(p.points)) warned.add(p.id);
  for (const f of garden.fences) if (past(f.points)) warned.add(f.id);
  garden.pools.forEach((p, i) => {
    if (past(pools[i])) warned.add(p.id);
  });
  return warned;
}
