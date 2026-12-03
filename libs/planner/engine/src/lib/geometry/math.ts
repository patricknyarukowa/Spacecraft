/** Plan coordinates in millimetres: x east, y north. */
export interface Point {
  readonly x: number;
  readonly y: number;
}

export function distance(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/** Twice the signed area (shoelace); positive for counter-clockwise. */
export function signedArea2(points: readonly Point[]): number {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum;
}

/** Floor area in square millimetres. */
export function area(points: readonly Point[]): number {
  return Math.abs(signedArea2(points)) / 2;
}

/** Cross product of (a - o) and (b - o). */
export function cross(o: Point, a: Point, b: Point): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

/** Dot product of (prev - current) and (next - current): positive when the two edges point the same way. */
export function dotAt(prev: Point, current: Point, next: Point): number {
  return (prev.x - current.x) * (next.x - current.x) + (prev.y - current.y) * (next.y - current.y);
}

function onSegment(a: Point, b: Point, p: Point): boolean {
  return (
    p.x >= Math.min(a.x, b.x) &&
    p.x <= Math.max(a.x, b.x) &&
    p.y >= Math.min(a.y, b.y) &&
    p.y <= Math.max(a.y, b.y)
  );
}

/** True when the segments cross, touch or overlap (the same rule as the server). */
export function segmentsIntersect(p1: Point, p2: Point, q1: Point, q2: Point): boolean {
  const d1 = Math.sign(cross(q1, q2, p1));
  const d2 = Math.sign(cross(q1, q2, p2));
  const d3 = Math.sign(cross(p1, p2, q1));
  const d4 = Math.sign(cross(p1, p2, q2));
  if (d1 !== d2 && d3 !== d4 && d1 !== 0 && d2 !== 0 && d3 !== 0 && d4 !== 0) {
    return true;
  }
  return (
    (d1 === 0 && onSegment(q1, q2, p1)) ||
    (d2 === 0 && onSegment(q1, q2, p2)) ||
    (d3 === 0 && onSegment(p1, p2, q1)) ||
    (d4 === 0 && onSegment(p1, p2, q2))
  );
}

/** The closest point to `p` on segment ab, and its distance along ab (0..length). */
export function projectOntoSegment(
  a: Point,
  b: Point,
  p: Point,
): { point: Point; along: number; distance: number } {
  const length = distance(a, b);
  if (length === 0) {
    return { point: a, along: 0, distance: distance(a, p) };
  }
  const ux = (b.x - a.x) / length;
  const uy = (b.y - a.y) / length;
  const along = Math.min(length, Math.max(0, (p.x - a.x) * ux + (p.y - a.y) * uy));
  const point = { x: a.x + ux * along, y: a.y + uy * along };
  return { point, along, distance: distance(point, p) };
}

/** Even-odd point-in-polygon test. */
export function pointInPolygon(p: Point, polygon: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i];
    const b = polygon[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}
