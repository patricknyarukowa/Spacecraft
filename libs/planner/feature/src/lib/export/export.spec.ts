import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { TestBed } from '@angular/core/testing';
import { buildGeometry, emptyScene, type HouseDocument } from '@spacecraft/planner/engine';
import { IMAGE_SAVER } from '../image-export';
import {
  exportParts,
  exportSheets,
  type ExportSource,
  furnitureLookup,
  houseOfOneRoom,
} from './export-content';
import { ExportDialog } from './export-dialog';
import { canWrite, writePdf } from './export-pdf';
import { writeWord } from './export-word';
import { type ExportDocument, exportProject, type ExportRequest, summaryOf } from './project-export';

const geometry = buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 }, 2500, []);
const one = houseOfOneRoom('a', 'Kitchen', geometry, emptyScene());

function house(count: number): HouseDocument {
  const rooms = Array.from({ length: count }, (_, i) => ({
    ...one.rooms[0],
    id: `r${i}`,
    name: `Room ${i}`,
    x: i * 4100,
  }));
  return {
    ...one,
    layout: { ...one.layout, floors: [{ level: 0, name: 'Ground floor', heightMm: 2750 }] },
    rooms,
    scenes: Object.fromEntries(rooms.map((r) => [r.id, emptyScene()])),
  };
}

const source = (over: Partial<ExportSource> = {}): ExportSource => ({
  kind: 'house',
  projectName: 'Rose Cottage',
  versionName: 'Current state',
  house: house(6),
  units: 'metric',
  lookup: () => undefined,
  itemName: () => 'Chair',
  wallTextureUrls: new Map(),
  ...over,
});

// A 1 x 1 pixel PNG.
const PIXEL = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='),
  (c) => c.charCodeAt(0),
);
const bytesOf = (blob: Blob): Promise<Uint8Array> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.readAsArrayBuffer(blob);
  });

const state = vi.hoisted(() => ({ webgl: true, taken: [] as unknown[], disposed: 0 }));
vi.mock('@spacecraft/planner/three', () => ({
  HousePictures: class {
    constructor() {
      if (!state.webgl) throw new Error('no WebGL');
    }
    load = () => Promise.resolve();
    take = (view: unknown) => {
      state.taken.push(view);
      return Promise.resolve(picture());
    };
    dispose = () => state.disposed++;
  },
}));
vi.mock('./sheet-canvas', () => ({
  loadSheetFonts: () => Promise.resolve(),
  sheetToBlob: () => Promise.resolve(picture()),
}));

/** jsdom's Blob can't be read as an ArrayBuffer, which every browser's can. */
function picture(): Blob {
  const blob = new Blob([PIXEL], { type: 'image/png' });
  blob.arrayBuffer = () => Promise.resolve(PIXEL.slice().buffer);
  return blob;
}

beforeEach(() => {
  state.webgl = true;
  state.taken.length = state.disposed = 0;
  vi.stubGlobal('fetch', async (url: string) => {
    const file = join(import.meta.dirname, '../../../../three/src/assets', url.replace('/planner/', ''));
    const data = await readFile(file);
    return { ok: true, arrayBuffer: () => Promise.resolve(new Uint8Array(data).buffer) };
  });
});
afterEach(() => vi.unstubAllGlobals());

const request = (over: Partial<ExportRequest> = {}): ExportRequest => {
  const s = over.source ?? source();
  return {
    source: s,
    format: 'images',
    parts: exportParts(s).filter((p) => p.chosen),
    showFurniture: true,
    progress: () => undefined,
    signal: new AbortController().signal,
    ...over,
  };
};

const documentOf = (over: Partial<ExportDocument> = {}): ExportDocument => {
  const s = source({ house: house(2) });
  const parts = exportParts(s);
  return {
    projectName: 'Rose Cottage',
    versionName: 'Current state',
    summary: summaryOf(s),
    date: '25 December 2026',
    pictures: [
      { name: 'From the front', group: 'Outside', image: picture(), widthPx: 3, heightPx: 2 },
      { name: 'Kitchen', group: 'Inside', image: picture(), widthPx: 3, heightPx: 2 },
    ],
    sheets: exportSheets(s, parts, { paper: 'a3', showFurniture: true, date: '' }),
    schedule: [],
    tables: [{ title: 'Rooms', columns: [{ name: 'Room', share: 1 }], rows: [['Kitchen']], total: false }],
    ...over,
  };
};

describe('what an export holds', () => {
  it('ticks the outside, each floor, four rooms and the plans; the other rooms can be ticked', () => {
    const parts = exportParts(source());
    expect(parts.filter((p) => p.chosen).map((p) => p.id)).toEqual([
      'outside:front',
      'outside:back',
      'floor:0',
      'room:r0',
      'room:r1',
      'room:r2',
      'room:r3',
      'plan:0',
    ]);
    expect(parts.filter((p) => !p.chosen).map((p) => p.id)).toEqual(['room:r4', 'room:r5']);
  });

  it('is the room and its plan for a project of one room', () => {
    const parts = exportParts({ kind: 'room', house: one });
    expect(parts.map((p) => p.id)).toEqual(['floor:0', 'room:a', 'plan:0']);
    expect(summaryOf({ house: one, units: 'metric' })).toBe('Kitchen, 12.0 m²');
    expect(summaryOf(source())).toBe('1 floor, 6 rooms, 72.0 m² of rooms');
  });

  it('finds models and colours through the catalogue', () => {
    const catalogue = new Map([
      ['c', { modelUrl: '/m.glb', variants: [{ name: 'Red', colourHex: '#f00' }] }],
    ]);
    const lookup = furnitureLookup(catalogue as never, (p) => `https://x${p}`);
    expect(lookup('c')?.modelUrl).toBe('https://x/m.glb');
    expect(lookup('gone')).toBeUndefined();
  });
});

describe('making the export', () => {
  it('zips several images in order, and gives one alone as a PNG', async () => {
    const many = await exportProject(request());
    expect(many.name).toBe('rose-cottage-current-state-images.zip');
    const names = Object.keys(unzipSync(await bytesOf(many.file)));
    expect(names).toHaveLength(8);
    expect(names[0]).toBe('01-from-the-front.png');
    expect(state.disposed).toBe(1);

    const plan = exportParts(source()).filter((p) => p.id === 'plan:0');
    const single = await exportProject(request({ parts: plan }));
    expect(single.name).toBe('rose-cottage-current-state-ground-floor-plan.png');
    expect(state.taken).toHaveLength(7);
  });

  it('goes on without pictures where there is no 3D, and says so', async () => {
    state.webgl = false;
    expect((await exportProject(request())).picturesMissing).toBe(true);
    const pictures = exportParts(source()).filter((p) => p.draws.kind === 'picture');
    await expect(exportProject(request({ parts: pictures }))).rejects.toThrow(/3D/);
  });

  it('stops when cancelled, and lets go of the 3D view', async () => {
    const cancel = new AbortController();
    const progress = (m: string) => {
      if (m.startsWith('Taking picture 2')) cancel.abort();
    };
    await expect(exportProject(request({ progress, signal: cancel.signal }))).rejects.toThrow();
    expect(state.taken.length).toBeLessThan(7);
    expect(state.disposed).toBe(1);
  });
});

describe('the documents', () => {
  it('writes a PDF with a cover, a page per picture and A3 drawings', async () => {
    const text = strFromU8(await bytesOf(await writePdf(documentOf())), true);
    expect(text.startsWith('%PDF-')).toBe(true);
    expect(text.match(/\/Type \/Page\b(?!s)/g)).toHaveLength(3);
    expect(text.match(/\/MediaBox \[0 0 1190/g)).toHaveLength(1);
    // Real text in our own font, not pictures of it.
    expect(text).toContain('InterRegular');
  });

  it('draws names its fonts can’t write another way', async () => {
    expect(canWrite('Café № 5'.replace('№', 'No'))).toBe(true);
    expect(canWrite('Kids’ room, 5.50 m × 4.50 m², 5′ 3″')).toBe(true);
    expect(canWrite('客厅')).toBe(false);
    const pdf = await writePdf(documentOf({ projectName: '客厅' }));
    expect(pdf.size).toBeGreaterThan(1000);
  });

  it('writes a Word document with headings, captions, alternative text and real tables', async () => {
    const parts = unzipSync(await bytesOf(await writeWord(documentOf())));
    const body = strFromU8(parts['word/document.xml']);
    for (const words of [
      'Rose Cottage',
      'Outside',
      'Inside',
      'From the front',
      '<w:tbl>',
      'w:orient="landscape"',
    ]) {
      expect(body).toContain(words);
    }
    expect(body).toContain('descr="Outside: From the front"');
  });
});

describe('the export dialog', () => {
  async function open(save = vi.fn().mockResolvedValue('saved')) {
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.open = false;
      this.dispatchEvent(new Event('close'));
    };
    TestBed.configureTestingModule({ providers: [{ provide: IMAGE_SAVER, useValue: { save } }] });
    const fixture = TestBed.createComponent(ExportDialog);
    fixture.detectChanges();
    const said: string[] = [];
    fixture.componentInstance.finished.subscribe((m) => said.push(m));
    fixture.componentInstance.open(source());
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const button = (name: string) =>
      [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === name) as HTMLButtonElement;
    const box = (id: string) =>
      el.querySelector<HTMLInputElement>(`[data-export-part="${id}"]`) as HTMLInputElement;
    return { fixture, el, button, box, save, said };
  }

  it('exports what is ticked, saves it, closes and says so', async () => {
    const { fixture, el, button, box, save, said } = await open();
    (el.querySelectorAll('input[type=radio]')[2] as HTMLInputElement).click();
    box('outside:back').click();
    fixture.detectChanges();
    button('Export').click();
    fixture.detectChanges();
    expect(button('Exporting…').disabled).toBe(true);
    await vi.waitFor(() => expect(said).toEqual(['Exported rose-cottage-current-state-images.zip.']));
    expect(state.taken).toHaveLength(6);
    expect(save).toHaveBeenCalledOnce();
    expect(el.querySelector('dialog')?.open).toBe(false);
  });

  it('can’t export nothing, and stays open with a message when it fails', async () => {
    const { fixture, el, button } = await open(vi.fn().mockRejectedValue(new Error('disk full')));
    const ticked = () =>
      [...el.querySelectorAll<HTMLInputElement>('[data-export-part]')].filter((b) => b.checked);
    const before = ticked();
    before.forEach((b) => b.click());
    fixture.detectChanges();
    expect(button('Export').disabled).toBe(true);
    before[0].click();
    (el.querySelectorAll('input[type=radio]')[2] as HTMLInputElement).click();
    fixture.detectChanges();
    button('Export').click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.textContent).toContain('could not be exported');
    });
    expect(el.querySelector('dialog')?.open).toBe(true);
  });

  it('gives nothing to save once cancelled', async () => {
    const { fixture, button, save, said } = await open();
    button('Export').click();
    fixture.detectChanges();
    button('Cancel').click();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(save).not.toHaveBeenCalled();
    expect(said).toEqual([]);
  });
});
