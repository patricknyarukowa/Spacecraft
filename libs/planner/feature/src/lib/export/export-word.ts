import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  HeadingLevel,
  ImageRun,
  Packer,
  PageNumber,
  PageOrientation,
  Paragraph,
  type ISectionOptions,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import type { ScheduleTable } from '@spacecraft/planner/engine';
import { loadSheetFonts, sheetToBlob } from './sheet-canvas';
import type { ExportDocument, ExportPicture } from './project-export';

const TWIPS_PER_MM = 1440 / 25.4;
/** docx sizes pictures in pixels at 96 to the inch. */
const PX_PER_MM = 96 / 25.4;
const mm = (value: number) => Math.round(value * TWIPS_PER_MM);

const MARGIN = 18;
/** Wide enough at the sides that two pictures and a heading fit on a page. */
const SIDE = 25;
const TEXT_WIDTH = 210 - 2 * SIDE;

/**
 * The project as a Word document on A4: headings, pictures with captions, the drawings on landscape pages and the rooms,
 * doors and windows as real tables, so the user can add to it and change it.
 */
export async function writeWord(content: ExportDocument): Promise<Blob> {
  const portrait = (children: ISectionOptions['children']): ISectionOptions => ({
    properties: {
      page: {
        size: { width: mm(210), height: mm(297) },
        margin: { top: mm(MARGIN), bottom: mm(MARGIN), left: mm(SIDE), right: mm(SIDE) },
      },
    },
    footers: { default: footer(content) },
    children,
  });

  const front: Paragraph[] = [
    new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun(content.projectName)] }),
    new Paragraph({ style: 'Subtitle', children: [new TextRun(content.versionName)] }),
    new Paragraph({ children: [new TextRun(content.summary)] }),
    new Paragraph({ spacing: { after: 240 }, children: [new TextRun(content.date)] }),
  ];
  let group = '';
  for (const p of content.pictures) {
    if (p.group !== group) {
      group = p.group;
      front.push(
        new Paragraph({
          heading: HeadingLevel.HEADING_1,
          children: [new TextRun(group)],
        }),
      );
    }
    front.push(...(await captioned(p)));
  }

  const sections: ISectionOptions[] = [portrait(front)];
  if (content.sheets.length > 0) await loadSheetFonts();
  for (const { sheet } of content.sheets) {
    const image = await sheetToBlob(sheet, 11);
    sections.push({
      properties: {
        page: {
          size: { width: mm(210), height: mm(297), orientation: PageOrientation.LANDSCAPE },
          margin: { top: 0, bottom: 0, left: 0, right: 0, header: 0, footer: 0 },
        },
      },
      // No footer: the drawing has its own title block, and fills the page so that it prints to scale.
      footers: { default: new Footer({ children: [] }) },
      children: [
        new Paragraph({
          spacing: { before: 0, after: 0 },
          children: [
            new ImageRun({
              type: 'png',
              data: await image.arrayBuffer(),
              transformation: { width: sheet.widthMm * PX_PER_MM, height: sheet.heightMm * PX_PER_MM },
              altText: {
                name: sheet.title,
                title: sheet.title,
                description: `${sheet.title}, drawn to scale`,
              },
              floating: {
                horizontalPosition: { relative: 'page', offset: 0 },
                verticalPosition: { relative: 'page', offset: 0 },
              },
            }),
          ],
        }),
      ],
    });
  }
  if (content.tables.length > 0) {
    sections.push(
      portrait(
        content.tables.flatMap((t) => [
          new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(t.title)] }),
          table(t),
          new Paragraph({ children: [] }),
        ]),
      ),
    );
  }

  const doc = new Document({
    title: `${content.projectName}: ${content.versionName}`,
    creator: 'Spacecraft',
    styles: {
      default: {
        document: { run: { font: 'Calibri', size: 22, color: '1E1E1E' } },
        title: { run: { font: 'Georgia', size: 56 }, paragraph: { spacing: { after: 60 } } },
        heading1: {
          run: { font: 'Georgia', size: 34, color: '1E1E1E' },
          paragraph: { spacing: { before: 240, after: 160 }, keepNext: true },
        },
      },
      paragraphStyles: [
        {
          id: 'Subtitle',
          name: 'Subtitle',
          basedOn: 'Normal',
          run: { size: 26, color: '6B665F' },
          paragraph: { spacing: { after: 160 } },
        },
        {
          id: 'Caption',
          name: 'caption',
          basedOn: 'Normal',
          run: { size: 20, color: '6B665F' },
          paragraph: { spacing: { before: 60, after: 280 } },
        },
      ],
    },
    sections,
  });
  return Packer.toBlob(doc);
}

async function captioned(p: ExportPicture): Promise<Paragraph[]> {
  const width = TEXT_WIDTH * PX_PER_MM;
  return [
    new Paragraph({
      keepNext: true,
      children: [
        new ImageRun({
          type: p.image.type === 'image/png' ? 'png' : 'jpg',
          data: await p.image.arrayBuffer(),
          transformation: { width, height: (width * p.heightPx) / p.widthPx },
          altText: { name: p.name, title: p.name, description: `${p.group}: ${p.name}` },
        }),
      ],
    }),
    new Paragraph({ style: 'Caption', children: [new TextRun(p.name)] }),
  ];
}

const footer = (content: ExportDocument): Footer =>
  new Footer({
    children: [
      new Paragraph({
        alignment: AlignmentType.RIGHT,
        children: [
          new TextRun({
            size: 18,
            color: '6B665F',
            children: [`${content.projectName}   `, PageNumber.CURRENT],
          }),
        ],
      }),
    ],
  });

function table(t: ScheduleTable): Table {
  const none = { style: BorderStyle.NONE, size: 0, color: 'auto' };
  const rule = { style: BorderStyle.SINGLE, size: 4, color: 'D9D4CC' };
  const widths = t.columns.map((c) => mm(c.share * TEXT_WIDTH));
  const row = (cells: readonly string[], bold: boolean, tableHeader = false) =>
    new TableRow({
      tableHeader,
      cantSplit: true,
      children: cells.map(
        (c, i) =>
          new TableCell({
            width: { size: widths[i], type: WidthType.DXA },
            margins: { top: 60, bottom: 60, left: 60, right: 60 },
            children: [
              new Paragraph({
                alignment: t.columns[i].right ? AlignmentType.RIGHT : AlignmentType.LEFT,
                children: [new TextRun({ text: c, bold, size: 19 })],
              }),
            ],
          }),
      ),
    });
  return new Table({
    layout: TableLayoutType.FIXED,
    width: { size: widths.reduce((s, w) => s + w, 0), type: WidthType.DXA },
    columnWidths: widths,
    borders: {
      top: none,
      left: none,
      right: none,
      bottom: rule,
      insideHorizontal: rule,
      insideVertical: none,
    },
    rows: [
      row(
        t.columns.map((c) => c.name),
        true,
        true,
      ),
      ...t.rows.map((r, i) => row(r, t.total && i === t.rows.length - 1)),
    ],
  });
}
