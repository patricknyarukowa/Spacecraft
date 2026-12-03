import type { GeometryCorner, RoomGeometry } from '@spacecraft/shared/models';
import type { Point } from './math';

export interface SnapOptions {
  /** Grid step in mm (0 turns grid snapping off). */
  readonly gridMm: number;
  /** How close (in mm) a point must be to an alignment or angle guide to snap to it. */
  readonly toleranceMm: number;
  /** Angle step in degrees for angle snapping (0 turns it off). */
  readonly angleStepDeg?: number;
}

/** A guide line the snapped point lies on, for the editor to draw. */
export interface SnapGuide {
  readonly kind: 'vertical' | 'horizontal' | 'angle';
  readonly from: Point;
  readonly to: Point;
}

export interface SnapResult {
  readonly point: Point;
  readonly guides: readonly SnapGuide[];
}

export function snapToGrid(value: number, stepMm: number): number {
  return stepMm > 0 ? Math.round(value / stepMm) * stepMm : Math.round(value);
}

/**
 * Snaps a point being placed or dragged next to its neighbour corners: first to the neighbours' x or y (making
 * walls square), then to an angle step from a neighbour, then to the grid for any axis that didn't align.
 */
export function snapPoint(raw: Point, neighbours: readonly Point[], options: SnapOptions): SnapResult {
  let x: number | null = null;
  let y: number | null = null;
  const guides: SnapGuide[] = [];

  for (const n of neighbours) {
    if (x === null && Math.abs(raw.x - n.x) <= options.toleranceMm) {
      x = n.x;
      guides.push({ kind: 'vertical', from: n, to: { x: n.x, y: raw.y } });
    }
    if (y === null && Math.abs(raw.y - n.y) <= options.toleranceMm) {
      y = n.y;
      guides.push({ kind: 'horizontal', from: n, to: { x: raw.x, y: n.y } });
    }
  }

  if (x === null && y === null && options.angleStepDeg) {
    for (const n of neighbours) {
      const snapped = snapAngle(n, raw, options.angleStepDeg);
      if (Math.hypot(snapped.x - raw.x, snapped.y - raw.y) <= options.toleranceMm) {
        guides.push({ kind: 'angle', from: n, to: snapped });
        return { point: { x: Math.round(snapped.x), y: Math.round(snapped.y) }, guides };
      }
    }
  }

  return {
    point: {
      x: x ?? snapToGrid(raw.x, options.gridMm),
      y: y ?? snapToGrid(raw.y, options.gridMm),
    },
    guides: guides.map((g) => ({
      ...g,
      to: { x: x ?? snapToGrid(raw.x, options.gridMm), y: y ?? snapToGrid(raw.y, options.gridMm) },
    })),
  };
}

/** `point` rotated about `anchor` to the nearest multiple of `stepDeg`, keeping its distance. */
export function snapAngle(anchor: Point, point: Point, stepDeg: number): Point {
  const dx = point.x - anchor.x;
  const dy = point.y - anchor.y;
  const length = Math.hypot(dx, dy);
  if (length === 0) {
    return point;
  }
  const step = (stepDeg * Math.PI) / 180;
  const angle = Math.round(Math.atan2(dy, dx) / step) * step;
  return { x: anchor.x + Math.cos(angle) * length, y: anchor.y + Math.sin(angle) * length };
}

/** The corners either side of `cornerId` in the outline. */
export function neighbourCorners(geometry: RoomGeometry, cornerId: string): GeometryCorner[] {
  const n = geometry.corners.length;
  const i = geometry.corners.findIndex((c) => c.id === cornerId);
  return i < 0 ? [] : [geometry.corners[(i + n - 1) % n], geometry.corners[(i + 1) % n]];
}
