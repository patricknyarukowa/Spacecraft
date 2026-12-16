import type { RoomGeometry, SceneDocument } from '@spacecraft/shared/models';
import type { Point } from '../geometry/math';
import { footprintCorners, itemFootprint, roomWalls } from './layout';

/** What a dimension-line end snapped to (ADR-126), so the plan can show it. */
export type MeasureSnap = 'corner' | 'edge' | 'grid';

/**
 * Where a dimension-line end lands near `p`: a room corner or an item corner within `radiusMm`, else the nearest
 * point on a wall or an item edge within it, else `p` rounded to 10 mm. Corners win over edges so a line can be
 * pinned exactly corner to corner.
 */
export function snapMeasurePoint(
  p: Point,
  geometry: RoomGeometry,
  scene: SceneDocument,
  radiusMm: number,
): { point: Point; snap: MeasureSnap } {
  const walls = roomWalls(geometry);
  const prints = scene.items.map((item) => footprintCorners(itemFootprint(item)));
  const corners = [...walls.map((w) => w.a), ...prints.flat()];
  const edges: [Point, Point][] = [
    ...walls.map((w): [Point, Point] => [w.a, w.b]),
    ...prints.flatMap((c) => c.map((a, i): [Point, Point] => [a, c[(i + 1) % c.length]])),
  ];

  const nearest = (candidates: readonly Point[]) => {
    let best: { point: Point; distance: number } | null = null;
    for (const c of candidates) {
      const distance = Math.hypot(c.x - p.x, c.y - p.y);
      if (distance <= radiusMm && (!best || distance < best.distance)) best = { point: c, distance };
    }
    return best?.point ?? null;
  };

  const corner = nearest(corners);
  if (corner) return { point: rounded(corner), snap: 'corner' };
  const edge = nearest(edges.map(([a, b]) => closestOnSegment(p, a, b)));
  if (edge) return { point: rounded(edge), snap: 'edge' };
  return { point: { x: Math.round(p.x / 10) * 10, y: Math.round(p.y / 10) * 10 }, snap: 'grid' };
}

function closestOnSegment(p: Point, a: Point, b: Point): Point {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length2 = dx * dx + dy * dy;
  const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length2));
  return { x: a.x + dx * t, y: a.y + dy * t };
}

const rounded = (p: Point): Point => ({ x: Math.round(p.x), y: Math.round(p.y) });
