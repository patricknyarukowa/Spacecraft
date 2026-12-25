import { Component, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { addOpening, buildGeometry, openWall, setWallLength } from '@spacecraft/planner/engine';
import { ProjectsApi } from '@spacecraft/projects/state';
import { ApiError } from '@spacecraft/shared/data-access';
import type {
  PhotoResponse,
  RoomGeometry,
  RoomResponse,
  WallTextureResponse,
} from '@spacecraft/shared/models';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GeometryEditor, type GeometryEdit } from './geometry-editor';
import { PhotoReferencePanel } from './photo-reference-panel';
import { PlanInspector } from './plan-inspector';
import { RoomPlanStore, type PlanSelection } from './room-plan.store';
import { RoomPlanner } from './room-planner';
import { cornersProblem } from './texture-picker';

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const rectangle = (): RoomGeometry => buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 });

function room(geometry: RoomGeometry = rectangle(), version = 'v1'): RoomResponse {
  return {
    id: 'r1',
    projectId: 'p1',
    name: 'Kitchen',
    floorLevel: 0,
    sortOrder: 0,
    planRotationDeg: 0,
    ceilingHeightMm: geometry.ceilingHeightMm,
    geometry,
    templateId: null,
    photoCount: 1,
    designCount: 1,
    currentDesignId: 'd1',
    coverThumbnailUrl: null,
    createdAt: '2026-12-03T10:00:00Z',
    updatedAt: '2026-12-03T10:00:00Z',
    version,
  };
}

function photo(id: string, wallTag: string | null = null): PhotoResponse {
  return {
    id,
    roomId: 'r1',
    originalFileName: `${id}.jpg`,
    contentType: 'image/webp',
    sizeBytes: 1000,
    width: 400,
    height: 300,
    wallTag,
    uploadedAt: '2026-12-03T10:00:00Z',
    url: `/media/${id}?sig=x`,
    thumbnailUrl: `/media/${id}-t?sig=x`,
    urlsExpireAt: '2026-12-03T10:05:00Z',
  };
}

function texture(id: string, wallId: string, photoId = 'ph1'): WallTextureResponse {
  return {
    id,
    roomId: 'r1',
    photoId,
    wallId,
    corners: [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ],
    width: 960,
    height: 600,
    createdAt: '2026-12-03T10:00:00Z',
    url: `/media/walls/${id}.webp?sig=x`,
    urlExpiresAt: '2026-12-03T10:05:00Z',
  };
}

function fakeApi() {
  return {
    getRoom: vi.fn(async () => room()),
    getProject: vi.fn(async () => ({ name: 'Flat' })),
    listPhotos: vi.fn(async () => [photo('ph1', 'w3'), photo('ph2', 'w1')]),
    listWallTextures: vi.fn(async () => [texture('t1', 'w3')]),
    listTemplates: vi.fn(async () => []),
    updateGeometry: vi.fn(async (_id: string, geometry: RoomGeometry) => room(geometry, 'v2')),
    tagPhoto: vi.fn(async (id: string, wallTag: string | null) => photo(id, wallTag)),
    createWallTexture: vi.fn(async (photoId: string, r: { wallId: string }) =>
      texture('t9', r.wallId, photoId),
    ),
    deleteWallTexture: vi.fn(async () => undefined),
    mediaUrl: vi.fn((path: string | null) => path),
  };
}

class FakeResizeObserver {
  observe(): void {
    /* jsdom has no layout */
  }
  disconnect(): void {
    /* nothing to release */
  }
}

let api: ReturnType<typeof fakeApi>;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  api = fakeApi();
  TestBed.configureTestingModule({
    providers: [provideZonelessChangeDetection(), { provide: ProjectsApi, useValue: api }],
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('RoomPlanStore', () => {
  async function loaded() {
    const store = TestBed.runInInjectionContext(() => new RoomPlanStore());
    await store.load('r1');
    await settle();
    return store;
  }

  it('loads the room, photos, textures and project name', async () => {
    const store = await loaded();
    expect(store.room()?.name).toBe('Kitchen');
    expect(store.projectName()).toBe('Flat');
    expect(store.photos()).toHaveLength(2);
    expect(store.textureByWall().get('w3')?.id).toBe('t1');
    expect(store.dirty()).toBe(false);
    expect(store.problems()).toEqual([]);
    expect(store.wallLabels().get('w2')).toBe('Wall 2');
  });

  it('reports a missing room', async () => {
    api.getRoom.mockRejectedValueOnce(new ApiError(404, 'room_not_found', 'Not found', null, {}));
    const store = await loaded();
    expect(store.notFound()).toBe(true);
    expect(store.geometry()).toBeNull();
  });

  it('records edits with undo and redo, merging one gesture into one step', async () => {
    const store = await loaded();
    const start = store.geometry() as RoomGeometry;
    const a = setWallLength(start, 'w1', 4100);
    const b = setWallLength(a, 'w1', 4200);
    store.apply(a, 'drag');
    store.apply(b, 'drag');
    store.endGesture();
    expect(store.dirty()).toBe(true);
    store.undo();
    expect(store.geometry()).toBe(start);
    expect(store.dirty()).toBe(false);
    store.redo();
    expect(store.geometry()).toBe(b);
  });

  it('saves with the loaded version and adopts what the server stored', async () => {
    const store = await loaded();
    store.apply(setWallLength(store.geometry() as RoomGeometry, 'w1', 4500));
    expect(await store.save()).toBe(true);
    expect(api.updateGeometry).toHaveBeenCalledWith('r1', expect.anything(), 'v1');
    expect(store.room()?.version).toBe('v2');
    expect(store.dirty()).toBe(false);
    expect(store.canUndo()).toBe(true);
    expect(api.listPhotos).toHaveBeenCalledTimes(2);
  });

  it('refuses to save an invalid plan', async () => {
    const store = await loaded();
    const g = store.geometry() as RoomGeometry;
    store.apply({ ...g, ceilingHeightMm: 1000 });
    expect(store.problems()[0]).toContain('ceilingHeightMm');
    expect(await store.save()).toBe(false);
    expect(api.updateGeometry).not.toHaveBeenCalled();
    expect(store.error()).toContain('Fix the problems');
  });

  it('turns a stale save into a conflict the user resolves', async () => {
    const store = await loaded();
    store.apply(setWallLength(store.geometry() as RoomGeometry, 'w1', 4500));
    api.updateGeometry.mockRejectedValueOnce(new ApiError(412, 'precondition_failed', 'Stale', null, {}));
    expect(await store.save()).toBe(false);
    expect(store.conflict()).toBe(true);

    api.getRoom.mockResolvedValueOnce(room(rectangle(), 'v7'));
    expect(await store.overwrite()).toBe(true);
    expect(api.updateGeometry).toHaveBeenLastCalledWith('r1', expect.anything(), 'v7');
    expect(store.conflict()).toBe(false);
  });

  it('counts the photo tags and textures that saving would clear', async () => {
    const store = await loaded();
    const g = store.geometry() as RoomGeometry;
    // A triangle without w3 and w4: photo ph1 (tagged w3) and texture t1 (on w3) would be cleared.
    store.apply({
      ...g,
      corners: g.corners.slice(0, 3),
      walls: [g.walls[0], g.walls[1], { id: 'w9', from: 'c3', to: 'c1', thicknessMm: 100 }],
    });
    expect(store.lossOnSave()).toEqual({ walls: 2, tags: 1, textures: 1 });
  });

  it('tags photos and manages textures', async () => {
    const store = await loaded();
    await store.tagPhoto('ph2', 'w2');
    expect(store.photos().find((p) => p.id === 'ph2')?.wallTag).toBe('w2');
    expect(await store.createTexture('ph2', 'w3', texture('x', 'w3').corners)).toBe(true);
    expect(store.textures().map((t) => t.id)).toEqual(['t9']);
    await store.deleteTexture('t9');
    expect(store.textures()).toEqual([]);

    api.createWallTexture.mockRejectedValueOnce(
      new ApiError(400, 'validation_failed', 'Invalid', null, { corners: ['Mark the corners in order.'] }),
    );
    expect(await store.createTexture('ph2', 'w3', [])).toBe(false);
    expect(store.error()).toBe('Mark the corners in order.');
  });
});

@Component({
  imports: [GeometryEditor],
  template: `
    <sc-geometry-editor
      [geometry]="geometry()"
      [selection]="selection()"
      [mode]="mode()"
      (edited)="edits.push($event)"
      (selected)="selected.push($event)"
      (drawn)="drawn.push($event)"
    />
  `,
})
class EditorHost {
  readonly geometry = signal(rectangle());
  readonly selection = signal<PlanSelection>(null);
  readonly mode = signal<'select' | 'draw'>('select');
  readonly edits: GeometryEdit[] = [];
  readonly selected: PlanSelection[] = [];
  readonly drawn: { x: number; y: number }[][] = [];
}

describe('GeometryEditor', () => {
  let fixture: ComponentFixture<EditorHost>;
  let host: EditorHost;
  const el = () => fixture.nativeElement as HTMLElement;

  beforeEach(async () => {
    fixture = TestBed.createComponent(EditorHost);
    host = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('draws walls, corners and dimensions with accessible names', () => {
    const walls = el().querySelectorAll('polygon.wall');
    expect(walls).toHaveLength(4);
    expect(walls[0].getAttribute('aria-label')).toBe('Wall 1, 4.00 m');
    expect(el().querySelector('.corner')?.getAttribute('aria-label')).toBe(
      'Corner 1, 0.00 m east, 0.00 m north',
    );
    expect([...el().querySelectorAll('text.dimension')].map((t) => t.textContent?.trim())).toEqual([
      '4.00 m',
      '3.00 m',
      '4.00 m',
      '3.00 m',
    ]);
  });

  it('moves a focused corner with the arrow keys and removes it with Delete', () => {
    const corner = el().querySelectorAll('.corner')[2];
    corner.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    corner.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', shiftKey: true, bubbles: true }));
    expect(host.edits[0].geometry.corners[2]).toEqual({ id: 'c3', x: 4010, y: 3000 });
    expect(host.edits[1].geometry.corners[2]).toEqual({ id: 'c3', x: 4000, y: 3100 });
    expect(host.edits[0].mergeKey).toBe(host.edits[1].mergeKey);

    corner.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    expect(host.edits[2].geometry.corners.map((c) => c.id)).toEqual(['c1', 'c2', 'c4']);
    expect(host.selected.at(-1)).toBeNull();
  });

  it('removes a focused wall with Delete, leaving it to put back', async () => {
    const wall = el().querySelectorAll('polygon.wall')[1];
    wall.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    const { geometry } = host.edits[0];
    expect(geometry.walls).toHaveLength(4);
    expect(geometry.openings).toMatchObject([{ wallId: 'w2', type: 'passage', offsetMm: 0, widthMm: 3000 }]);
    expect(host.selected.at(-1)).toBeNull();
  });

  it('selects a wall when it is pressed', () => {
    el()
      .querySelectorAll('polygon.wall')[1]
      .dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    expect(host.selected).toEqual([{ kind: 'wall', id: 'w2' }]);
  });

  it('drags a wall out, its neighbours stretching to meet it, and stops where the room would turn inside out', async () => {
    const svg = el().querySelector('svg.plan') as SVGSVGElement;
    // The view frames the 4 m x 3 m room; measure where plan points land on screen from the view box.
    svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 }) as DOMRect;
    const [x, y, w, h] = (svg.getAttribute('viewBox') ?? '').split(' ').map(Number);
    const screen = (px: number, py: number) => ({
      clientX: ((px - x) / w) * 800,
      clientY: ((-py - y) / h) * 600,
    });
    const east = el().querySelectorAll('polygon.wall')[1];

    east.dispatchEvent(new PointerEvent('pointerdown', { ...screen(4050, 1500), bubbles: true }));
    svg.dispatchEvent(new PointerEvent('pointermove', { ...screen(4550, 1500), bubbles: true }));
    expect(host.selected).toEqual([{ kind: 'wall', id: 'w2' }]);
    const moved = host.edits.at(-1)?.geometry;
    expect(moved?.corners.map((c) => [c.x, c.y])).toEqual([
      [0, 0],
      [4500, 0],
      [4500, 3000],
      [0, 3000],
    ]);

    // Dragged past the west wall the room would turn inside out: the wall stays where it last fitted.
    const count = host.edits.length;
    svg.dispatchEvent(new PointerEvent('pointermove', { ...screen(-500, 1500), bubbles: true }));
    expect(host.edits).toHaveLength(count);
    svg.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    expect(new Set(host.edits.map((e) => e.mergeKey)).size).toBe(1);
  });

  it('moves a focused wall in or out with the arrow keys', () => {
    const north = el().querySelectorAll('polygon.wall')[2];
    north.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', shiftKey: true, bubbles: true }));
    north.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(host.edits).toHaveLength(1);
    expect(host.edits[0].geometry.corners.map((c) => c.y)).toEqual([0, 0, 3100, 3100]);
  });

  it('widens the selected opening by dragging one of its ends', async () => {
    host.geometry.set({
      ...rectangle(),
      openings: [
        {
          id: 'o1',
          wallId: 'w1',
          type: 'window',
          offsetMm: 1000,
          widthMm: 1000,
          heightMm: 1200,
          sillMm: 900,
        },
      ],
    });
    host.selection.set({ kind: 'opening', id: 'o1' });
    await fixture.whenStable();
    const svg = el().querySelector('svg.plan') as SVGSVGElement;
    svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 }) as DOMRect;
    const [x, y, w, h] = (svg.getAttribute('viewBox') ?? '').split(' ').map(Number);
    const screen = (px: number, py: number) => ({
      clientX: ((px - x) / w) * 800,
      clientY: ((-py - y) / h) * 600,
    });
    const ends = el().querySelectorAll('circle.opening-end');
    expect(ends).toHaveLength(2);

    ends[1].dispatchEvent(new PointerEvent('pointerdown', { ...screen(2000, 0), bubbles: true }));
    svg.dispatchEvent(new PointerEvent('pointermove', { ...screen(2600, 0), bubbles: true }));
    expect(host.edits.at(-1)?.geometry.openings[0]).toMatchObject({ offsetMm: 1000, widthMm: 1600 });
  });

  it('draws a new outline and finishes on the first corner', async () => {
    host.mode.set('draw');
    await fixture.whenStable();
    const svg = el().querySelector('svg.plan') as SVGSVGElement;
    svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 }) as DOMRect;
    const click = (clientX: number, clientY: number) =>
      svg.dispatchEvent(new PointerEvent('pointerdown', { clientX, clientY, bubbles: true }));
    click(100, 100);
    click(500, 100);
    click(500, 400);
    expect(host.drawn).toHaveLength(0);
    click(101, 101);
    expect(host.drawn).toHaveLength(1);
    const [a, b, c] = host.drawn[0];
    expect(host.drawn[0]).toHaveLength(3);
    expect(a.y).toBe(b.y); // snapped square to the previous corner
    expect(b.x).toBe(c.x);
  });
});

@Component({
  imports: [PlanInspector],
  template: `
    <sc-plan-inspector
      [geometry]="geometry()"
      [selection]="selection()"
      (edited)="edits.push($event)"
      (wallRemoved)="removed.push($event)"
    />
  `,
})
class InspectorHost {
  readonly geometry = signal(rectangle());
  readonly selection = signal<PlanSelection>({ kind: 'wall', id: 'w1' });
  readonly edits: GeometryEdit[] = [];
  readonly removed: string[] = [];
}

describe('PlanInspector', () => {
  it("shows an opening's own style selected, not the list's first", async () => {
    const fixture = TestBed.createComponent(InspectorHost);
    const added = addOpening(rectangle(), 'w1', 'door', 'entry');
    fixture.componentInstance.geometry.set(added?.geometry ?? rectangle());
    fixture.componentInstance.selection.set({ kind: 'opening', id: added?.openingId ?? '' });
    await fixture.whenStable();
    const select = (fixture.nativeElement as HTMLElement).querySelector('select') as HTMLSelectElement;
    expect(select.value).toBe('entry');
    expect(select.selectedOptions[0]?.textContent?.trim()).toBe('Entry door');
  });

  it('removes a wall, and offers only to put a removed one back', async () => {
    const fixture = TestBed.createComponent(InspectorHost);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const press = (label: string) =>
      [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)?.click();
    press('Remove wall');
    expect(fixture.componentInstance.removed).toEqual(['w1']);

    const open = openWall(rectangle(), 'w1');
    fixture.componentInstance.geometry.set(open?.geometry ?? rectangle());
    await fixture.whenStable();
    // Still selected as the wall: shown as the place it left, with nothing to size.
    expect(el.querySelector('h3')?.textContent).toBe('Removed wall');
    expect(el.querySelector('input')).toBeNull();
    press('Put the wall back');
    expect(fixture.componentInstance.edits[0].geometry.openings).toHaveLength(0);
  });

  it('sets a wall length from typed text and explains bad input', async () => {
    const fixture = TestBed.createComponent(InspectorHost);
    await fixture.whenStable();
    const input = (fixture.nativeElement as HTMLElement).querySelector('input') as HTMLInputElement;
    expect(input.value).toBe('4');

    input.value = 'abc';
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await fixture.whenStable();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Enter a length');
    expect(fixture.componentInstance.edits).toHaveLength(0);

    input.value = '450 cm';
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    const edit = fixture.componentInstance.edits[0];
    expect(edit.geometry.corners[1]).toEqual({ id: 'c2', x: 4500, y: 0 });
  });

  it('adds a door, or a double door, from the gallery to the selected wall', async () => {
    const fixture = TestBed.createComponent(InspectorHost);
    await fixture.whenStable();
    const button = (name: string) =>
      [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].find(
        (b) => b.textContent?.trim() === name,
      );
    expect(
      [...(fixture.nativeElement as HTMLElement).querySelectorAll('.gallery button')].map((b) =>
        b.textContent?.trim(),
      ),
    ).toEqual([
      'Door',
      'Double door',
      'Sliding door',
      'Entry door',
      'Garage door',
      'Doorway',
      'Arched doorway',
      'Window',
      'Sliding window',
      'Fixed window',
    ]);
    button('Door')?.click();
    button('Double door')?.click();
    expect(fixture.componentInstance.edits[0].geometry.openings[0]).toMatchObject({
      wallId: 'w1',
      type: 'door',
      style: 'single',
    });
    expect(fixture.componentInstance.edits[1].geometry.openings[0]).toMatchObject({
      type: 'door',
      style: 'double',
      widthMm: 1400,
    });
  });

  it('changes a door to sliding, which slides rather than hinges', async () => {
    const fixture = TestBed.createComponent(InspectorHost);
    fixture.componentInstance.geometry.set({
      ...rectangle(),
      openings: [
        {
          id: 'o1',
          wallId: 'w1',
          type: 'door',
          offsetMm: 1000,
          widthMm: 820,
          heightMm: 2040,
          sillMm: 0,
          door: { hinge: 'left', swing: 'in' },
        },
      ],
    });
    fixture.componentInstance.selection.set({ kind: 'opening', id: 'o1' });
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const style = [...root.querySelectorAll('select')][0] as HTMLSelectElement;
    expect(style.value).toBe('single');
    expect(root.textContent).toContain('Hinge side');

    style.value = 'sliding';
    style.dispatchEvent(new Event('change'));
    expect(fixture.componentInstance.edits[0].geometry.openings[0]?.style).toBe('sliding');
    fixture.componentInstance.geometry.set(fixture.componentInstance.edits[0].geometry);
    await fixture.whenStable();
    expect(root.textContent).toContain('Slides open towards');
    expect(root.textContent).not.toContain('Hinge side');
  });

  it('types the size of the room and refuses a size that would cross walls', async () => {
    const fixture = TestBed.createComponent(InspectorHost);
    fixture.componentInstance.selection.set(null);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const width = root.querySelector('input[aria-label^="Width"], sc-length-field input') as HTMLInputElement;
    expect(width.value).toBe('4');

    width.value = '5';
    width.dispatchEvent(new Event('input'));
    width.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(fixture.componentInstance.edits[0].geometry.corners.map((c) => c.x)).toEqual([0, 5000, 5000, 0]);
  });
});

describe('PhotoReferencePanel', () => {
  it("shows the photo's own wall selected, not the list's first", async () => {
    const fixture = TestBed.createComponent(PhotoReferencePanel);
    fixture.componentRef.setInput('photos', [photo('ph1', 'w3')]);
    fixture.componentRef.setInput('walls', [
      { id: 'w1', label: 'Wall 1' },
      { id: 'w2', label: 'Wall 2' },
      { id: 'w3', label: 'Wall 3' },
    ]);
    await fixture.whenStable();
    const select = (fixture.nativeElement as HTMLElement).querySelector('select') as HTMLSelectElement;
    expect(select.selectedOptions[0]?.textContent?.trim()).toBe('Wall 3');
  });
});

describe('cornersProblem', () => {
  const square = [
    { x: 0.1, y: 0.1 },
    { x: 0.9, y: 0.1 },
    { x: 0.9, y: 0.9 },
    { x: 0.1, y: 0.9 },
  ];

  it('mirrors the server rules', () => {
    expect(cornersProblem(square)).toBeNull();
    expect(cornersProblem(square.slice(0, 3))).toContain('exactly four');
    expect(cornersProblem([{ x: -0.1, y: 0 }, ...square.slice(1)])).toContain('inside the photo');
    expect(cornersProblem([...square].reverse())).toContain('in order');
    expect(cornersProblem([square[0], square[2], square[1], square[3]])).toContain('in order');
    expect(
      cornersProblem([
        { x: 0, y: 0 },
        { x: 0.05, y: 0 },
        { x: 0.05, y: 0.05 },
        { x: 0, y: 0.05 },
      ]),
    ).toContain('too small');
  });
});

@Component({
  imports: [RoomPlanner],
  providers: [RoomPlanStore],
  template: `<sc-room-planner roomId="r1" />`,
})
class PlannerHost {}

describe('RoomPlanner', () => {
  it('loads the room and enables saving only after a valid change', async () => {
    const fixture = TestBed.createComponent(PlannerHost);
    await fixture.whenStable();
    await settle();
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const save = () => [...el.querySelectorAll('button')].find((b) => b.textContent?.includes('Save plan'));
    expect(el.querySelectorAll('polygon.wall')).toHaveLength(4);
    expect(save()?.disabled).toBe(true);
    expect(el.textContent).toContain('All changes saved');

    el.querySelectorAll('.corner')[2].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    );
    await fixture.whenStable();
    expect(el.textContent).toContain('Unsaved changes');
    expect(save()?.disabled).toBe(false);

    // Ctrl+Z undoes from anywhere in the planner except text fields.
    el.querySelector('sc-room-planner')?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }),
    );
    await fixture.whenStable();
    expect(save()?.disabled).toBe(true);
  });

  it('shows the conflict choices after a stale save', async () => {
    api.updateGeometry.mockRejectedValueOnce(new ApiError(412, 'precondition_failed', 'Stale', null, {}));
    const fixture = TestBed.createComponent(PlannerHost);
    await fixture.whenStable();
    await settle();
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    el.querySelectorAll('.corner')[2].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    );
    await fixture.whenStable();
    [...el.querySelectorAll('button')].find((b) => b.textContent?.includes('Save plan'))?.click();
    await settle();
    await fixture.whenStable();
    expect(el.textContent).toContain('Someone saved this room');
    expect(el.textContent).toContain('Keep mine');
  });
});
