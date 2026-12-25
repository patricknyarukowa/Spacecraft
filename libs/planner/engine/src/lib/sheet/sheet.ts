import type { Point } from '../geometry/math';

/**
 * A drawing sheet in paper millimetres, x right and y down from the top-left corner (PLAN section 27). It says what to
 * draw and nothing about how: the PDF writes the marks as vectors, and Word and the images draw them on a canvas, so
 * every format shows the same drawing at the same scale.
 */
export interface Sheet {
  readonly widthMm: number;
  readonly heightMm: number;
  readonly title: string;
  readonly marks: readonly SheetMark[];
}

export interface PolygonMark {
  readonly kind: 'polygon';
  readonly points: readonly Point[];
  readonly fill?: string;
  readonly stroke?: string;
  readonly widthMm?: number;
  readonly dash?: readonly number[];
}

export interface LineMark {
  readonly kind: 'line';
  readonly points: readonly Point[];
  readonly stroke: string;
  readonly widthMm: number;
  readonly dash?: readonly number[];
}

export interface TextMark {
  readonly kind: 'text';
  /** The baseline at the start, middle or end of the text, by `align`. */
  readonly at: Point;
  readonly text: string;
  readonly sizeMm: number;
  readonly font: SheetFont;
  readonly colour: string;
  readonly align: 'left' | 'center' | 'right';
  /** Anticlockwise as you look at the page: 90 reads from the bottom up. */
  readonly angleDeg: number;
  /** The text is drawn smaller rather than wider than this. */
  readonly maxWidthMm?: number;
  /** White behind the text, so lines passing under it don't cross it out. */
  readonly halo?: boolean;
}

export type SheetFont = 'regular' | 'bold' | 'display';
export type SheetMark = PolygonMark | LineMark | TextMark;

export const INK = '#1e1e1e';
export const MUTED = '#6b665f';
export const FAINT = '#a8a29a';
export const RULE = '#d9d4cc';

export const text = (
  at: Point,
  value: string,
  sizeMm: number,
  more: Partial<Omit<TextMark, 'kind' | 'at' | 'text' | 'sizeMm'>> = {},
): TextMark => ({
  kind: 'text',
  at,
  text: value,
  sizeMm,
  font: 'regular',
  colour: INK,
  align: 'left',
  angleDeg: 0,
  ...more,
});

export const line = (
  points: readonly Point[],
  widthMm = 0.18,
  stroke = INK,
  dash?: readonly number[],
): LineMark => ({ kind: 'line', points, widthMm, stroke, ...(dash ? { dash } : {}) });

export const box = (
  x: number,
  y: number,
  w: number,
  h: number,
  more: Partial<Omit<PolygonMark, 'kind' | 'points'>> = {},
): PolygonMark => ({
  kind: 'polygon',
  points: [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ],
  ...more,
});

/** How wide a piece of text comes out, near enough to lay a drawing out; the renderers measure it properly. */
export const roughWidth = (value: string, sizeMm: number): number => value.length * sizeMm * 0.55;

/**
 * Where text measured at `widthMm` goes once it is fitted to its `maxWidthMm`: its size, its white backing, and its
 * start point. Shared by every renderer so a halo is the same shape in all of them.
 */
export function placeText(
  mark: TextMark,
  widthMm: number,
): { sizeMm: number; widthMm: number; start: Point; halo: Point[] } {
  const shrink = mark.maxWidthMm && widthMm > mark.maxWidthMm ? mark.maxWidthMm / widthMm : 1;
  const w = widthMm * shrink;
  const size = mark.sizeMm * shrink;
  const turn = (mark.angleDeg * Math.PI) / 180;
  const at = (along: number, up: number): Point => ({
    x: mark.at.x + along * Math.cos(turn) - up * Math.sin(turn),
    y: mark.at.y - along * Math.sin(turn) - up * Math.cos(turn),
  });
  const from = mark.align === 'left' ? 0 : mark.align === 'center' ? -w / 2 : -w;
  const pad = size * 0.18;
  return {
    sizeMm: size,
    widthMm: w,
    start: at(from, 0),
    halo: [
      at(from - pad, -size * 0.24),
      at(from + w + pad, -size * 0.24),
      at(from + w + pad, size * 0.82),
      at(from - pad, size * 0.82),
    ],
  };
}
