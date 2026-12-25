import { placeText, type Sheet, type SheetFont, type SheetMark } from '@spacecraft/planner/engine';

const FAMILY: Record<SheetFont, string> = {
  regular: "400 {size}px 'Inter Variable', Inter, sans-serif",
  bold: "600 {size}px 'Inter Variable', Inter, sans-serif",
  display: "500 {size}px 'Fraunces Variable', Fraunces, serif",
};

/** Text is measured and drawn at this many pixels to the em, then scaled: tiny canvas fonts round their widths. */
const EM = 100;

/** Draws a sheet on a canvas at this many pixels to the paper millimetre. */
export function drawSheet(context: CanvasRenderingContext2D, sheet: Sheet, pixelsPerMm: number): void {
  context.save();
  context.scale(pixelsPerMm, pixelsPerMm);
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, sheet.widthMm, sheet.heightMm);
  context.lineJoin = 'round';
  for (const mark of sheet.marks) drawMark(context, mark);
  context.restore();
}

function drawMark(c: CanvasRenderingContext2D, mark: SheetMark): void {
  if (mark.kind === 'text') {
    if (!mark.text) return;
    c.font = FAMILY[mark.font].replace('{size}', String(EM));
    const measured = (c.measureText(mark.text).width / EM) * mark.sizeMm;
    const placed = placeText(mark, measured);
    if (mark.halo) {
      c.fillStyle = '#ffffff';
      trace(c, placed.halo, true);
      c.fill();
    }
    c.save();
    c.translate(placed.start.x, placed.start.y);
    c.rotate((-mark.angleDeg * Math.PI) / 180);
    c.scale(placed.sizeMm / EM, placed.sizeMm / EM);
    c.fillStyle = mark.colour;
    c.fillText(mark.text, 0, 0);
    c.restore();
    return;
  }
  if (mark.points.length < 2) return;
  trace(c, mark.points, mark.kind === 'polygon');
  if (mark.kind === 'polygon' && mark.fill) {
    c.fillStyle = mark.fill;
    c.fill();
  }
  if (mark.stroke) {
    c.strokeStyle = mark.stroke;
    c.lineWidth = mark.widthMm ?? 0.18;
    c.setLineDash([...(mark.dash ?? [])]);
    c.stroke();
    c.setLineDash([]);
  }
}

function trace(
  c: CanvasRenderingContext2D,
  points: readonly { x: number; y: number }[],
  closed: boolean,
): void {
  c.beginPath();
  points.forEach((p, i) => (i === 0 ? c.moveTo(p.x, p.y) : c.lineTo(p.x, p.y)));
  if (closed) c.closePath();
}

/** The page's own fonts, loaded in the weights the drawings use (a canvas doesn't wait for them itself). */
export async function loadSheetFonts(): Promise<void> {
  const fonts = globalThis.document?.fonts;
  if (!fonts) return;
  await Promise.allSettled(Object.values(FAMILY).map((f) => fonts.load(f.replace('{size}', '16'), 'Aa1″×²')));
}

export async function sheetToBlob(
  sheet: Sheet,
  pixelsPerMm: number,
  type = 'image/png',
  quality?: number,
): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(sheet.widthMm * pixelsPerMm);
  canvas.height = Math.round(sheet.heightMm * pixelsPerMm);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('This browser cannot draw the plan.');
  drawSheet(context, sheet, pixelsPerMm);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
  // Frees the pixels now rather than at the next collection: a phone runs out quickly otherwise.
  canvas.width = canvas.height = 0;
  if (!blob) throw new Error('The plan could not be drawn.');
  return blob;
}
