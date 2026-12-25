import type { RoomGeometry } from '@spacecraft/shared/models';
import type { Point } from './math';
import type { WallFrame } from './edit';

type Opening = RoomGeometry['openings'][number];

/** A quarter-circle swing from the open leaf's tip back to where it closes, around the hinge. */
export interface PlanArc {
  readonly centre: Point;
  readonly from: Point;
  readonly to: Point;
  readonly radius: number;
}

/**
 * How an opening is drawn on the 2D plan (ADR-123), in plan millimetres (y north). `gap` covers the wall where the
 * opening is; `lines` and `arcs` draw over it:
 * - doors: a leaf standing open at 90° with its swing arc (an entry door too), two for a double door, a panel with an
 *   arrow for a sliding door, and for a garage door its closed panel with the overhead tracks dashed;
 * - windows: the two wall faces and the glass between them, a centre mullion on a wide casement, and two staggered
 *   sashes for a sliding window;
 * - passages: the gap alone, with the head of an arched one dashed across the wall faces (it is overhead). One as wide
 *   as its wall (a wall that was removed) is dashed too, so the plan still shows where the room ends.
 * `dashed` lines are things above the cut plane, drawn dashed as architects do.
 */
export interface PlanSymbol {
  readonly gap: readonly Point[];
  readonly lines: readonly (readonly [Point, Point])[];
  readonly arcs: readonly PlanArc[];
  readonly dashed: readonly (readonly [Point, Point])[];
}

/** How far a garage door's overhead tracks are drawn into the room. */
const GARAGE_TRACK_MM = 600;

/** A casement at least this wide shows its mullion on the plan, as in 3D. */
const MULLION_FROM_MM = 800;
/** Share of its width a sliding door stands open, as in 3D. */
const SLIDE_OPEN = 0.45;

export function openingSymbol(opening: Opening, frame: WallFrame): PlanSymbol {
  const t = frame.wall.thicknessMm;
  const at = (s: number, n: number): Point => ({
    x: frame.from.x + frame.ux * s + frame.nx * n,
    y: frame.from.y + frame.uy * s + frame.ny * n,
  });
  const start = opening.offsetMm;
  const end = opening.offsetMm + opening.widthMm;
  const width = opening.widthMm;
  const gap = [at(start, -1), at(end, -1), at(end, t + 1), at(start, t + 1)];

  if (opening.type === 'window') {
    const lines: [Point, Point][] = [
      [at(start, 0), at(end, 0)],
      [at(start, t), at(end, t)],
    ];
    const style = opening.style ?? 'casement';
    if (style === 'sliding') {
      const middle = (start + end) / 2;
      lines.push([at(start, t * 0.4), at(middle + width * 0.05, t * 0.4)]);
      lines.push([at(middle - width * 0.05, t * 0.6), at(end, t * 0.6)]);
    } else {
      lines.push([at(start, t / 2), at(end, t / 2)]);
      if (style === 'casement' && width >= MULLION_FROM_MM) {
        const middle = (start + end) / 2;
        lines.push([at(middle, 0), at(middle, t)]);
      }
    }
    return { gap, lines, arcs: [], dashed: [] };
  }

  if (opening.type === 'passage') {
    const dashed: [Point, Point][] =
      opening.style === 'arch' || (start <= 1 && end >= Math.floor(frame.length) - 1)
        ? [
            [at(start, 0), at(end, 0)],
            [at(start, t), at(end, t)],
          ]
        : [];
    return { gap, lines: [], arcs: [], dashed };
  }
  if (opening.type !== 'door') return { gap, lines: [], arcs: [], dashed: [] };

  const inward = (opening.door?.swing ?? 'in') === 'in';
  const hingeAtStart = (opening.door?.hinge ?? 'left') === 'left';
  // The face the door opens towards, and the direction into that side.
  const base = inward ? 0 : t;
  const out = inward ? -1 : 1;
  const style = opening.style ?? 'single';

  if (style === 'garage') {
    // A sectional door, closed just inside the opening, with its tracks running overhead into the room.
    const track = Math.min(GARAGE_TRACK_MM, width);
    return {
      gap,
      lines: [[at(start, -50), at(end, -50)]],
      arcs: [],
      dashed: [
        [at(start + 40, -50), at(start + 40, -50 - track)],
        [at(end - 40, -50), at(end - 40, -50 - track)],
      ],
    };
  }

  if (style === 'sliding') {
    const shift = width * SLIDE_OPEN * (hingeAtStart ? -1 : 1);
    const panel = base + out * 40;
    const lo = Math.max(0, start + shift);
    const hi = Math.min(frame.length, end + shift);
    // An arrow along the panel, pointing the way it opens.
    const tail = (start + end) / 2 - (shift / Math.abs(shift)) * width * 0.15;
    const head = (start + end) / 2 + (shift / Math.abs(shift)) * width * 0.15;
    const barb = (shift / Math.abs(shift)) * Math.min(80, width * 0.08);
    const arrow = base + out * 120;
    return {
      gap,
      lines: [
        [at(lo, panel), at(hi, panel)],
        [at(tail, arrow), at(head, arrow)],
        [at(head, arrow), at(head - barb, arrow - 50)],
        [at(head, arrow), at(head - barb, arrow + 50)],
      ],
      arcs: [],
      dashed: [],
    };
  }

  const leaves =
    style === 'double'
      ? [
          { hinge: start, free: start + width / 2 },
          { hinge: end, free: end - width / 2 },
        ]
      : [{ hinge: hingeAtStart ? start : end, free: hingeAtStart ? end : start }];
  const lines: [Point, Point][] = [];
  const arcs: PlanArc[] = [];
  for (const leaf of leaves) {
    const radius = Math.abs(leaf.free - leaf.hinge);
    const hinge = at(leaf.hinge, base);
    const tip = at(leaf.hinge, base + out * radius);
    lines.push([hinge, tip]);
    arcs.push({ centre: hinge, from: tip, to: at(leaf.free, base), radius });
  }
  return { gap, lines, arcs, dashed: [] };
}

/**
 * An SVG path for a plan arc drawn with y flipped (screen y = -plan y), as both plans draw. The sweep flag follows
 * from which way round the arc turns on screen; swings are at most 90°, so the small arc is always the one.
 */
export function svgArcPath(arc: PlanArc): string {
  const ax = arc.from.x - arc.centre.x;
  const ay = -(arc.from.y - arc.centre.y);
  const bx = arc.to.x - arc.centre.x;
  const by = -(arc.to.y - arc.centre.y);
  const sweep = ax * by - ay * bx > 0 ? 1 : 0;
  return `M ${arc.from.x} ${-arc.from.y} A ${arc.radius} ${arc.radius} 0 0 ${sweep} ${arc.to.x} ${-arc.to.y}`;
}

/**
 * "Door", "Double door", "Sliding window", "Arched doorway" and so on: a casement window, a single door and a plain
 * doorway are the plain ones.
 */
export function openingName(o: Pick<Opening, 'type' | 'style'>): string {
  if (o.type === 'passage') return o.style === 'arch' ? 'Arched doorway' : 'Doorway';
  const type = o.type.charAt(0).toUpperCase() + o.type.slice(1);
  if (!o.style || o.style === 'single' || o.style === 'casement') return type;
  return `${o.style.charAt(0).toUpperCase() + o.style.slice(1)} ${o.type}`;
}
