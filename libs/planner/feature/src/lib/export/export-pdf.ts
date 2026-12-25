import { jsPDF } from 'jspdf';
import { placeText, type Sheet, type SheetFont, type SheetMark } from '@spacecraft/planner/engine';
import { loadSheetFonts, sheetToBlob } from './sheet-canvas';
import type { ExportDocument } from './project-export';

const PT_PER_MM = 72 / 25.4;
const FONTS: Record<SheetFont, { readonly file: string; readonly name: string }> = {
  regular: { file: 'inter-regular.ttf', name: 'InterRegular' },
  bold: { file: 'inter-semibold.ttf', name: 'InterSemiBold' },
  display: { file: 'fraunces-medium.ttf', name: 'FrauncesMedium' },
};

/** What the shipped fonts can write. A name in another script is drawn by the browser, with the device's own fonts. */
const WRITABLE = /^[ -\u024f\u0370-\u03ff\u0400-\u045f\u1e00-\u1eff\u2010-\u203a\u20a0-\u20bf\u2122\u2212]*$/;
export const canWrite = (text: string): boolean => WRITABLE.test(text);

const base64 = (bytes: Uint8Array): string => {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
};

async function addFonts(pdf: jsPDF): Promise<void> {
  await Promise.all(
    Object.values(FONTS).map(async ({ file, name }) => {
      const response = await fetch(`/planner/fonts/${file}`);
      if (!response.ok) throw new Error('The fonts for the PDF could not be loaded.');
      pdf.addFileToVFS(file, base64(new Uint8Array(await response.arrayBuffer())));
      pdf.addFont(file, name, 'normal', undefined, 'Identity-H');
    }),
  );
}

/**
 * The project as a PDF: a cover, a page for each picture, the drawings as vectors on A3, and the list of rooms, doors
 * and windows. The drawings stay sharp at any zoom, and print to scale.
 */
export async function writePdf(content: ExportDocument): Promise<Blob> {
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape', compress: true });
  pdf.setProperties({ title: `${content.projectName}: ${content.versionName}`, creator: 'Spacecraft' });
  await addFonts(pdf);

  const page = { w: 297, h: 210, margin: 14 };
  const [hero, ...rest] = content.pictures;
  if (hero) await image(pdf, hero.image, { x: 0, y: 0, w: page.w, h: 140 }, 'cover');
  const top = hero ? 158 : 90;
  const cover: SheetMark[] = [
    mark(content.projectName, page.margin, top, 12, 'display', '#1e1e1e', page.w - 2 * page.margin),
    mark(content.versionName, page.margin, top + 9, 4.6, 'regular', '#6b665f', page.w - 2 * page.margin),
    mark(content.summary, page.margin, top + 24, 3.6, 'regular', '#1e1e1e', page.w - 2 * page.margin),
    mark(content.date, page.margin, top + 30, 3.6, 'regular', '#6b665f', 120),
  ];
  await drawMarks(pdf, { widthMm: page.w, heightMm: page.h, title: '', marks: cover });

  for (const p of rest) {
    pdf.addPage('a4', 'landscape');
    await image(pdf, p.image, { x: page.margin, y: page.margin, w: page.w - 28, h: 166 }, 'contain');
    await drawMarks(pdf, {
      widthMm: page.w,
      heightMm: page.h,
      title: '',
      marks: [
        mark(p.name, page.margin, 193, 5.4, 'display', '#1e1e1e', 200),
        { ...mark(p.group, page.w - page.margin, 193, 3.2, 'regular', '#6b665f', 60), align: 'right' },
      ],
    });
  }
  for (const sheet of [...content.sheets.map((s) => s.sheet), ...content.schedule]) {
    pdf.addPage([sheet.heightMm, sheet.widthMm], 'landscape');
    await drawMarks(pdf, sheet);
  }
  return pdf.output('blob');
}

const mark = (
  text: string,
  x: number,
  y: number,
  sizeMm: number,
  font: SheetFont,
  colour: string,
  maxWidthMm: number,
): SheetMark & { kind: 'text' } => ({
  kind: 'text',
  at: { x, y },
  text,
  sizeMm,
  font,
  colour,
  align: 'left',
  angleDeg: 0,
  maxWidthMm,
});

/** Places a picture in a box: filling it (the edges cropped) or whole inside it. */
async function image(
  pdf: jsPDF,
  blob: Blob,
  into: { x: number; y: number; w: number; h: number },
  how: 'cover' | 'contain',
): Promise<void> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const { width, height } = pdf.getImageProperties(bytes);
  const scale =
    how === 'cover' ? Math.max(into.w / width, into.h / height) : Math.min(into.w / width, into.h / height);
  const w = width * scale;
  const h = height * scale;
  if (how === 'cover') {
    pdf.saveGraphicsState();
    pdf.rect(into.x, into.y, into.w, into.h, null);
    pdf.clip();
    pdf.discardPath();
  }
  pdf.addImage(
    bytes,
    blob.type === 'image/png' ? 'PNG' : 'JPEG',
    into.x + (into.w - w) / 2,
    into.y + (into.h - h) / 2,
    w,
    h,
  );
  if (how === 'cover') pdf.restoreGraphicsState();
}

async function drawMarks(pdf: jsPDF, sheet: Sheet): Promise<void> {
  if (!sheet.marks.every((m) => m.kind !== 'text' || canWrite(m.text))) {
    await loadSheetFonts();
    const picture = await sheetToBlob(sheet.title ? sheet : textStrip(sheet), 10, 'image/png');
    const strip = sheet.title ? sheet : textStrip(sheet);
    const y = sheet.title ? 0 : (strip as Sheet & { top: number }).top;
    pdf.addImage(new Uint8Array(await picture.arrayBuffer()), 'PNG', 0, y, strip.widthMm, strip.heightMm);
    return;
  }
  for (const m of sheet.marks) drawMark(pdf, m);
}

/** Only the band of a picture page its words are in, so drawing them as an image leaves the picture alone. */
function textStrip(sheet: Sheet): Sheet & { top: number } {
  const texts = sheet.marks.filter((m) => m.kind === 'text');
  const top = Math.min(...texts.map((t) => t.at.y - t.sizeMm * 1.1));
  const bottom = Math.max(...texts.map((t) => t.at.y + t.sizeMm * 0.5));
  return {
    ...sheet,
    top,
    heightMm: bottom - top,
    marks: texts.map((t) => ({ ...t, at: { x: t.at.x, y: t.at.y - top } })),
  };
}

function drawMark(pdf: jsPDF, m: SheetMark): void {
  if (m.kind === 'text') {
    if (!m.text) return;
    pdf.setFont(FONTS[m.font].name, 'normal');
    pdf.setFontSize(m.sizeMm * PT_PER_MM);
    const placed = placeText(m, pdf.getTextWidth(m.text));
    if (m.halo) {
      pdf.setFillColor('#ffffff');
      path(pdf, placed.halo, true, 'F');
    }
    pdf.setFontSize(placed.sizeMm * PT_PER_MM);
    pdf.setTextColor(m.colour);
    pdf.text(m.text, placed.start.x, placed.start.y, { angle: m.angleDeg });
    return;
  }
  if (m.points.length < 2) return;
  const fill = m.kind === 'polygon' ? m.fill : undefined;
  if (fill) pdf.setFillColor(fill);
  if (m.stroke) {
    pdf.setDrawColor(m.stroke);
    pdf.setLineWidth(m.widthMm ?? 0.18);
    pdf.setLineDashPattern([...(m.dash ?? [])], 0);
  }
  if (!fill && !m.stroke) return;
  path(pdf, m.points, m.kind === 'polygon', fill && m.stroke ? 'FD' : fill ? 'F' : 'S');
}

function path(
  pdf: jsPDF,
  points: readonly { x: number; y: number }[],
  closed: boolean,
  style: 'F' | 'S' | 'FD',
): void {
  const steps = points.slice(1).map((p, i) => [p.x - points[i].x, p.y - points[i].y]);
  pdf.lines(steps, points[0].x, points[0].y, [1, 1], style, closed);
}
