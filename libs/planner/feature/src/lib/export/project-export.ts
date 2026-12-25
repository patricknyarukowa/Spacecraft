import {
  formatArea,
  houseSchedule,
  scheduleTables,
  type ScheduleTable,
  type Sheet,
} from '@spacecraft/planner/engine';
import { exportFileName } from '../image-export';
import {
  exportDate,
  type ExportFormat,
  type ExportGroup,
  type ExportPart,
  exportSchedule,
  exportSheets,
  type ExportSource,
} from './export-content';

/** A 3D picture, taken. */
export interface ExportPicture {
  readonly name: string;
  readonly group: ExportGroup;
  readonly image: Blob;
  readonly widthPx: number;
  readonly heightPx: number;
}

/** What the PDF and Word writers are given: everything drawn, nothing left to decide. */
export interface ExportDocument {
  readonly projectName: string;
  readonly versionName: string;
  readonly summary: string;
  readonly date: string;
  readonly pictures: readonly ExportPicture[];
  readonly sheets: readonly { readonly part: ExportPart; readonly sheet: Sheet }[];
  readonly schedule: readonly Sheet[];
  readonly tables: readonly ScheduleTable[];
}

export interface ExportRequest {
  readonly source: ExportSource;
  readonly format: ExportFormat;
  readonly parts: readonly ExportPart[];
  readonly showFurniture: boolean;
  readonly progress: (message: string) => void;
  readonly signal: AbortSignal;
}

export interface ExportResult {
  readonly file: Blob;
  readonly name: string;
  /** The device can't draw in 3D, so the pictures were left out. */
  readonly picturesMissing: boolean;
}

/** Pictures are 3:2. The documents hold JPEGs, which print well at this size and keep the file small enough to send. */
const PICTURE = { width: 1800, height: 1200 };

/**
 * Makes the export on the user's own device (ADR-168): nothing is sent to the server. The 3D library, the PDF and Word
 * writers and the ZIP are each loaded only when they are needed.
 */
export async function exportProject(request: ExportRequest): Promise<ExportResult> {
  const { source, format, parts, progress, signal } = request;
  const date = exportDate();
  const pictureParts = parts.filter((p) => p.draws.kind === 'picture');
  const images = format === 'images';
  const { pictures, missing } = await takePictures(source, pictureParts, images, progress, signal);
  signal.throwIfAborted();
  if (parts.length > 0 && missing && pictureParts.length === parts.length) {
    throw new Error('This device can’t draw in 3D, so there is nothing to export. Choose a plan as well.');
  }

  progress('Drawing the plans…');
  const sheets = exportSheets(source, parts, {
    paper: format === 'word' ? 'a4' : 'a3',
    showFurniture: request.showFurniture,
    date,
  });
  const fileName = (extension: string, ...more: string[]) =>
    exportFileName([source.projectName, source.versionName, ...more], extension);

  if (images) {
    const { loadSheetFonts, sheetToBlob } = await import('./sheet-canvas');
    await loadSheetFonts();
    const files: { name: string; image: Blob }[] = pictures.map((p) => ({ name: p.name, image: p.image }));
    for (const { part, sheet } of sheets) {
      signal.throwIfAborted();
      files.push({ name: part.name, image: await sheetToBlob(sheet, 9) });
    }
    if (files.length === 1) {
      return { file: files[0].image, name: fileName('png', files[0].name), picturesMissing: missing };
    }
    progress('Putting the pictures together…');
    const { zip } = await import('fflate');
    const entries: Record<string, [Uint8Array, { level: 0 }]> = {};
    for (const [i, f] of files.entries()) {
      // Numbered, so they sort in this order and two rooms with one name keep both pictures.
      const name = exportFileName([String(i + 1).padStart(2, '0'), f.name]);
      entries[name] = [new Uint8Array(await f.image.arrayBuffer()), { level: 0 }];
    }
    const bytes = await new Promise<Uint8Array>((resolve, reject) =>
      zip(entries, (error, data) => (error ? reject(error) : resolve(data))),
    );
    signal.throwIfAborted();
    const file = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/zip' });
    return { file, name: fileName('zip', 'images'), picturesMissing: missing };
  }

  const drawn = sheets.length > 0;
  const content: ExportDocument = {
    projectName: source.projectName,
    versionName: source.versionName,
    summary: summaryOf(source),
    date,
    pictures,
    sheets,
    schedule: drawn ? exportSchedule(source) : [],
    tables: drawn ? scheduleTables(source.house, source.units) : [],
  };
  progress(format === 'pdf' ? 'Writing the PDF…' : 'Writing the Word document…');
  const file =
    format === 'pdf'
      ? await (await import('./export-pdf')).writePdf(content)
      : await (await import('./export-word')).writeWord(content);
  signal.throwIfAborted();
  return { file, name: fileName(format === 'pdf' ? 'pdf' : 'docx'), picturesMissing: missing };
}

async function takePictures(
  source: ExportSource,
  parts: readonly ExportPart[],
  png: boolean,
  progress: (message: string) => void,
  signal: AbortSignal,
): Promise<{ pictures: ExportPicture[]; missing: boolean }> {
  if (parts.length === 0) return { pictures: [], missing: false };
  progress('Loading the furniture and finishes…');
  const { HousePictures } = await import('@spacecraft/planner/three');
  let camera: InstanceType<typeof HousePictures>;
  try {
    camera = new HousePictures(source);
  } catch {
    return { pictures: [], missing: true };
  }
  try {
    await camera.load();
    const pictures: ExportPicture[] = [];
    for (const [i, part] of parts.entries()) {
      signal.throwIfAborted();
      if (part.draws.kind !== 'picture') continue;
      progress(`Taking picture ${i + 1} of ${parts.length}: ${part.name}`);
      // Lets the message show, and Cancel be pressed, between two pictures.
      await new Promise((resolve) => setTimeout(resolve, 0));
      const { width, height } = PICTURE;
      const image = await camera.take(part.draws.view, width, height, png ? 'image/png' : 'image/jpeg', 0.9);
      pictures.push({ name: part.name, group: part.group, image, widthPx: width, heightPx: height });
    }
    return { pictures, missing: false };
  } finally {
    camera.dispose();
  }
}

/** "2 floors, 7 rooms, 124.5 m² of rooms". */
export function summaryOf(source: Pick<ExportSource, 'house' | 'units'>): string {
  const floors = houseSchedule(source.house);
  const rooms = floors.reduce((s, f) => s + f.rooms.length, 0);
  const area = formatArea(
    floors.reduce((s, f) => s + f.areaMm2, 0),
    source.units,
  );
  const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  if (rooms === 1) return `${floors[0].rooms[0].name}, ${area}`;
  return `${count(floors.length, 'floor')}, ${count(rooms, 'room')}, ${area} of rooms`;
}
