import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ProjectsApi } from '@spacecraft/projects/state';
import { ApiError } from '@spacecraft/shared/data-access';
import type {
  FindRoomsResponse,
  FloorPlanResponse,
  RoomResponse,
  TracedRoomDraft,
  UpdateFloorPlanRequest,
} from '@spacecraft/shared/models';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlanTraceEditor } from './plan-trace-editor';
import { PlanTraceStore, TRACE_AUTOSAVE_MS } from './plan-trace.store';
import { PlanTracer } from './plan-tracer';

/** A 1000 × 800 px plan; with the scale line 500 px = 5 m, one pixel is 10 mm. */
function plan(overrides: Partial<FloorPlanResponse> = {}): FloorPlanResponse {
  return {
    id: 'fp1',
    projectId: 'p1',
    originalFileName: 'plan.png',
    sizeBytes: 1000,
    width: 1000,
    height: 800,
    scale: null,
    mmPerPixel: null,
    rotation: 0,
    floorLevel: 0,
    draft: { schemaVersion: 1, rooms: [] },
    roomCount: 0,
    uploadedAt: '2026-12-17T10:00:00Z',
    updatedAt: '2026-12-17T10:00:00Z',
    url: '/media/plan?sig=x',
    thumbnailUrl: '/media/plan-t?sig=x',
    urlsExpireAt: '2026-12-17T10:05:00Z',
    version: 'v1',
    ...overrides,
  };
}

const scaled = (overrides: Partial<FloorPlanResponse> = {}) =>
  plan({ scale: { ax: 100, ay: 100, bx: 600, by: 100, lengthMm: 5000 }, mmPerPixel: 10, ...overrides });

const traced = {
  schemaVersion: 1,
  rooms: [
    {
      id: 'r1',
      name: 'Kitchen',
      points: [
        { x: 100, y: 100 },
        { x: 500, y: 100 },
        { x: 500, y: 400 },
        { x: 100, y: 400 },
      ],
      openings: [],
      suggested: false,
    },
  ],
};

/** Two rooms our server would suggest: one over the traced kitchen, one beside it with a door. */
function suggestion(id: string, x: number, doors = 0): TracedRoomDraft {
  return {
    id,
    name: `Room ${id}`,
    points: [
      { x, y: 100 },
      { x: x + 300, y: 100 },
      { x: x + 300, y: 400 },
      { x, y: 400 },
    ],
    openings: Array.from({ length: doors }, () => ({ wallIndex: 0, type: 'door', from: 0.2, to: 0.5 })),
    suggested: true,
  };
}

const found: FindRoomsResponse = {
  rooms: [suggestion('s1', 110), suggestion('s2', 500, 1)],
  doors: 1,
  windows: 0,
  passages: 0,
};

function api(initial: FloorPlanResponse) {
  let version = 1;
  return {
    getFloorPlan: vi.fn(async () => initial),
    updateFloorPlan: vi.fn(
      async (...args: [id: string, request: UpdateFloorPlanRequest, version: string]) => {
        const request = args[1];
        version++;
        return {
          ...initial,
          scale: request.scale ?? null,
          rotation: request.rotation,
          floorLevel: request.floorLevel,
          draft: request.draft,
          version: `v${version}`,
        };
      },
    ),
    createRoomsBatch: vi.fn(async () => [{ id: 'room1', name: 'Kitchen' } as RoomResponse]),
    findRooms: vi.fn(async (): Promise<FindRoomsResponse> => found),
    mediaUrl: (p: string) => p,
  };
}

function setup(initial: FloorPlanResponse) {
  const mock = api(initial);
  TestBed.configureTestingModule({
    providers: [provideZonelessChangeDetection(), PlanTraceStore, { provide: ProjectsApi, useValue: mock }],
  });
  return { store: TestBed.inject(PlanTraceStore), mock };
}

describe('PlanTraceStore', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('starts on the scale step with a line across the middle when the plan has no scale', async () => {
    const { store } = setup(plan());
    await store.load('fp1');
    expect(store.mode()).toBe('scale');
    expect(store.frame()).toBeNull();
    expect(store.scaleEnds()).toEqual({ a: { x: 300, y: 400 }, b: { x: 700, y: 400 } });
  });

  it('works out millimetres per pixel from the line and the typed length, and refuses unusable ones', async () => {
    const { store } = setup(plan());
    await store.load('fp1');
    store.moveScaleEnds({ x: 100, y: 100 }, { x: 600, y: 100 });
    expect(store.setScaleLength(5000)).toBe(true);
    expect(store.mmPerPixel()).toBe(10);
    expect(store.setScaleLength(50)).toBe(false);
    store.moveScaleEnds({ x: 100, y: 100 }, { x: 105, y: 100 });
    // Moving the ends keeps the length, so the scale follows the line: 5000 mm over 5 px is refused.
    expect(store.mmPerPixel()).toBeNull();
  });

  it('shows rooms in plan millimetres, sized by the scale and turned with the plan', async () => {
    const { store } = setup(scaled({ draft: traced }));
    await store.load('fp1');
    const [kitchen] = store.rooms();
    expect(kitchen.wallLengths).toEqual([4000, 3000, 4000, 3000]);
    expect([kitchen.widthMm, kitchen.depthMm]).toEqual([4000, 3000]);
    store.turn(90);
    expect(store.rotation()).toBe(90);
    expect([store.rooms()[0].widthMm, store.rooms()[0].depthMm]).toEqual([3000, 4000]);
    store.turn(-90);
    store.turn(-90);
    expect(store.rotation()).toBe(270);
  });

  it('saves the draft a second after the last change, with the version it read, and keeps the new version', async () => {
    const { store, mock } = setup(scaled());
    await store.load('fp1');
    store.addRoom(traced.rooms[0].points, 'Kitchen');
    store.renameRoom('r1', 'Kitchen and dining');
    expect(store.saveState()).toBe('unsaved');
    await vi.advanceTimersByTimeAsync(TRACE_AUTOSAVE_MS - 10);
    expect(mock.updateFloorPlan).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20);
    expect(mock.updateFloorPlan).toHaveBeenCalledTimes(1);
    const [id, request, version] = mock.updateFloorPlan.mock.calls[0];
    expect(id).toBe('fp1');
    expect(version).toBe('v1');
    expect(request.scale).toEqual({ ax: 100, ay: 100, bx: 600, by: 100, lengthMm: 5000 });
    expect(request.draft.rooms).toEqual([
      { ...traced.rooms[0], name: 'Kitchen and dining', suggested: false },
    ]);
    expect(store.saveState()).toBe('saved');
    store.renameRoom('r1', 'Kitchen');
    await store.flush();
    expect(mock.updateFloorPlan.mock.calls[1][2]).toBe('v2');
  });

  it('stops saving after a conflict and says to reload, instead of overwriting the other tab', async () => {
    const { store, mock } = setup(scaled());
    await store.load('fp1');
    mock.updateFloorPlan.mockRejectedValueOnce(new ApiError(412, null, 'Changed', null, {}));
    store.addRoom(traced.rooms[0].points, 'Kitchen');
    await store.flush();
    expect(store.saveState()).toBe('conflict');
    expect(store.error()).toMatch(/another tab/);
    store.renameRoom('r1', 'Den');
    await vi.advanceTimersByTimeAsync(TRACE_AUTOSAVE_MS * 3);
    expect(mock.updateFloorPlan).toHaveBeenCalledTimes(1);
  });

  it('sets a wall length keeping the angles, and refuses one that would leave the plan', async () => {
    const { store } = setup(scaled({ draft: traced }));
    await store.load('fp1');
    expect(store.setWallLength('r1', 0, 4500)).toBe(true);
    expect(store.rooms()[0].wallLengths).toEqual([4500, 3000, 4500, 3000]);
    expect(store.setWallLength('r1', 0, 20_000)).toBe(false);
    expect(store.rooms()[0].wallLengths[0]).toBe(4500);
  });

  it('puts a door its usual width round the click and keeps its ends on the wall', async () => {
    const { store } = setup(scaled({ draft: traced }));
    await store.load('fp1');
    store.addOpening('r1', 0, 'door', 0.5);
    store.addOpening('r1', 1, 'window', 0.99);
    const [door, window] = store.draft().rooms[0].openings;
    expect(door.wallIndex).toBe(0);
    expect((door.to - door.from) * 4000).toBeCloseTo(820, 0);
    expect((door.from + door.to) / 2).toBeCloseTo(0.5, 3);
    expect(window.to).toBe(1);
    store.updateOpening('r1', 0, { from: 0.9, to: 0.2 });
    expect(store.draft().rooms[0].openings[0]).toMatchObject({ from: 0.2, to: 0.9 });
  });

  it('creates every room at once with its place on the plan, then clears the draft', async () => {
    const { store, mock } = setup(scaled({ draft: traced, floorLevel: 1 }));
    await store.load('fp1');
    store.addOpening('r1', 0, 'door', 0.5);
    const created = await store.createRooms();
    expect(created).toHaveLength(1);
    const [projectId, request] = mock.createRoomsBatch.mock.calls[0] as unknown as [
      string,
      {
        floorPlanId: string;
        floorLevel: number;
        rooms: {
          name: string;
          planXMm: number;
          planYMm: number;
          geometry: { walls: unknown[]; openings: { type: string }[] };
        }[];
      },
    ];
    expect(projectId).toBe('p1');
    expect(request.floorPlanId).toBe('fp1');
    expect(request.floorLevel).toBe(1);
    expect(request.rooms[0]).toMatchObject({ name: 'Kitchen', planXMm: 1000, planYMm: 4000 });
    expect(request.rooms[0].geometry.walls).toHaveLength(4);
    expect(request.rooms[0].geometry.openings.map((o) => o.type)).toEqual(['door']);
    expect(store.draft().rooms).toEqual([]);
    const lastSave = mock.updateFloorPlan.mock.calls.at(-1)?.[1];
    expect(lastSave?.draft.rooms).toEqual([]);
  });

  it('creates nothing while a room has a problem, and shows the server’s reason when it refuses', async () => {
    const bad = {
      schemaVersion: 1,
      rooms: [{ ...traced.rooms[0], points: traced.rooms[0].points.slice(0, 2) }],
    };
    const { store, mock } = setup(scaled({ draft: bad }));
    await store.load('fp1');
    expect(store.rooms()[0].problems.length).toBeGreaterThan(0);
    expect(store.canCreate()).toBe(false);
    expect(await store.createRooms()).toBeNull();
    expect(mock.createRoomsBatch).not.toHaveBeenCalled();

    store.deleteRoom('r1');
    store.addRoom(traced.rooms[0].points, 'Kitchen');
    mock.createRoomsBatch.mockRejectedValueOnce(
      new ApiError(400, null, 'Invalid', null, { rooms: ['A project can have at most 50 rooms.'] }),
    );
    expect(await store.createRooms()).toBeNull();
    expect(store.error()).toBe('A project can have at most 50 rooms.');
    expect(store.draft().rooms).toHaveLength(1);
  });
});

describe('PlanTracer', () => {
  let fixture: ComponentFixture<PlanTracer>;
  let store: PlanTraceStore;

  async function mount(initial: FloorPlanResponse) {
    const { mock } = setup(initial);
    store = TestBed.inject(PlanTraceStore);
    await store.load('fp1');
    fixture = TestBed.createComponent(PlanTracer);
    await fixture.whenStable();
    return mock;
  }

  afterEach(() => store?.dispose());

  it('traces a room from clicks: snaps to right angles, closes on the first corner and names it', async () => {
    await mount(scaled());
    store.startTracing();
    const tracer = fixture.componentInstance;
    tracer.act({ x: 100, y: 100 });
    tracer.act({ x: 500, y: 103 }); // A little off level: snapped to the right angle.
    tracer.act({ x: 500, y: 400 });
    tracer.act({ x: 100, y: 400 });
    expect(store.outline()).toHaveLength(4);
    expect(store.outline()[1].y).toBeCloseTo(100, 0);
    tracer.act({ x: 102, y: 101 }); // On the first corner: closes the room.
    expect(store.outline()).toEqual([]);
    expect(store.rooms()).toHaveLength(1);
    expect(store.rooms()[0].room.name).toBe('Room 1');
    expect(store.rooms()[0].wallLengths).toEqual([4000, 3000, 4000, 3000]);
    expect(store.selectedRoomId()).toBe('r1');
    expect(store.mode()).toBe('select');
  });

  it('snaps a new room’s corner onto a corner of a room already traced, so shared walls meet', async () => {
    await mount(scaled({ draft: traced }));
    store.startTracing();
    fixture.componentInstance.act({ x: 503, y: 98 });
    expect(store.outline()[0]).toEqual({ x: 500, y: 100 });
  });

  it('adds a door on the wall nearest the click and selects that room', async () => {
    await mount(scaled({ draft: traced }));
    store.mode.set('opening');
    store.openingType.set('window');
    fixture.componentInstance.act({ x: 300, y: 102 });
    expect(store.draft().rooms[0].openings).toEqual([
      expect.objectContaining({ wallIndex: 0, type: 'window' }),
    ]);
    fixture.componentInstance.act({ x: 300, y: 250 }); // Inside the room, far from any wall.
    expect(store.draft().rooms[0].openings).toHaveLength(1);
  });

  it('selects a room by clicking inside it, and clears the selection outside', async () => {
    await mount(scaled({ draft: traced }));
    store.mode.set('select');
    fixture.componentInstance.act({ x: 300, y: 250 });
    expect(store.selectedRoomId()).toBe('r1');
    fixture.componentInstance.act({ x: 800, y: 700 });
    expect(store.selectedRoomId()).toBeNull();
  });

  it('can be used from the keyboard: arrows move a crosshair, Enter places a corner, Backspace and Escape undo', async () => {
    await mount(scaled());
    store.startTracing();
    fixture.detectChanges();
    const svg = fixture.nativeElement.querySelector('svg') as SVGSVGElement;
    expect(svg.getAttribute('tabindex')).toBe('0');
    expect(svg.getAttribute('aria-label')).toMatch(/Arrow keys/);
    const press = (key: string) => svg.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    press('Enter');
    press('ArrowRight');
    press('ArrowRight');
    press('Enter');
    expect(store.outline()).toHaveLength(2);
    expect(store.outline()[1].x).toBeGreaterThan(store.outline()[0].x);
    press('Backspace');
    expect(store.outline()).toHaveLength(1);
    press('Escape');
    expect(store.outline()).toEqual([]);
  });

  it('keeps labels their screen size when the plan loads after the tracer, as it does on the page', async () => {
    let report: ((entries: { contentRect: { width: number; height: number } }[]) => void) | undefined;
    const observed: Element[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: typeof report) {
          report = callback;
        }
        observe(element: Element) {
          observed.push(element);
        }
        disconnect() {
          /* nothing to release */
        }
      },
    );
    try {
      setup(scaled({ draft: traced }));
      store = TestBed.inject(PlanTraceStore);
      fixture = TestBed.createComponent(PlanTracer);
      await fixture.whenStable(); // Rendered with no plan yet, so there is no SVG.
      await store.load('fp1');
      // A phone-sized box: half a screen pixel per plan pixel.
      report?.([{ contentRect: { width: 500, height: 400 } }]);
      await fixture.whenStable();
      expect(observed).toEqual([fixture.nativeElement]);
      // The scale line's label is 14 screen pixels: 28 plan pixels here (the default 800 × 600 box gives 18.7).
      const label = (fixture.nativeElement as HTMLElement).querySelector('text.label');
      expect(Number(label?.getAttribute('font-size'))).toBeCloseTo(28, 5);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('draws the plan turned with the rooms on it', async () => {
    await mount(scaled({ draft: traced, rotation: 90 }));
    fixture.detectChanges();
    const svg = fixture.nativeElement.querySelector('svg') as SVGSVGElement;
    expect(svg.getAttribute('viewBox')).toBe('0 0 800 1000');
    expect(svg.querySelector('g[transform]')?.getAttribute('transform')).toBe('matrix(0 1 -1 0 800 0)');
    expect(svg.querySelectorAll('polygon.room')).toHaveLength(1);
  });
});

describe('Find rooms (PLAN 22.1)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('adds the rooms found as suggestions beside the traced ones, and saves them marked', async () => {
    const { store, mock } = setup(scaled({ draft: traced }));
    await store.load('fp1');

    expect(await store.findRooms()).toBe('done');

    expect(mock.findRooms).toHaveBeenCalledWith('fp1');
    // The first suggestion covers the kitchen, which wins; the second is added as Room 2 with its door.
    expect(store.draft().rooms.map((r) => [r.id, r.name, r.suggested ?? false])).toEqual([
      ['r1', 'Kitchen', false],
      ['s1', 'Room 2', true],
    ]);
    expect(store.draft().rooms[1].openings).toHaveLength(1);
    expect(store.findMessage()).toBe(
      'Found 1 room, 1 door and 0 windows. 1 room was left out: already traced or too small to use. Check each one: keep it, change it or delete it.',
    );
    await store.flush();
    const saved = mock.updateFloorPlan.mock.calls.at(-1)?.[1].draft.rooms ?? [];
    expect(saved.map((r) => r.suggested)).toEqual([false, true]);
  });

  it('holds back Create until every suggestion is kept or deleted', async () => {
    const { store } = setup(scaled({ draft: traced }));
    await store.load('fp1');
    await store.findRooms();
    expect(store.canCreate()).toBe(false);
    expect(store.createBlocked()).toBe('Check the suggested room first: keep or delete it.');

    store.keepSuggestion('s1');
    expect(store.unchecked()).toEqual([]);
    expect(store.canCreate()).toBe(true);
    expect(store.createBlocked()).toBeNull();
  });

  it('keeps a suggestion that is changed, removes the unchecked ones, and keeps all', async () => {
    const { store, mock } = setup(scaled());
    mock.findRooms.mockResolvedValue({ ...found, rooms: [suggestion('a', 100), suggestion('b', 500)] });
    await store.load('fp1');
    await store.findRooms();
    expect(store.unchecked().map((r) => r.id)).toEqual(['s1', 's2']);

    store.renameRoom('s1', 'Lounge');
    expect(store.unchecked().map((r) => r.id)).toEqual(['s2']);
    store.removeSuggestions();
    expect(store.draft().rooms.map((r) => r.name)).toEqual(['Lounge']);

    await store.findRooms(); // Lounge is kept now, so only the second room comes back.
    expect(store.draft().rooms.map((r) => [r.name, r.suggested ?? false])).toEqual([
      ['Lounge', false],
      ['Room 2', true],
    ]);
    store.keepAllSuggestions();
    expect(store.unchecked()).toEqual([]);
  });

  it('undoes a run in one step, until anything else changes the draft', async () => {
    const { store } = setup(scaled({ draft: traced }));
    await store.load('fp1');
    await store.findRooms();
    expect(store.canUndoFind()).toBe(true);
    store.undoFind();
    expect(store.draft().rooms.map((r) => r.id)).toEqual(['r1']);
    expect(store.canUndoFind()).toBe(false);

    await store.findRooms();
    store.keepSuggestion('s1');
    expect(store.canUndoFind()).toBe(false);
  });

  it('says so when nothing is found, and leaves the draft alone', async () => {
    const { store, mock } = setup(scaled({ draft: traced }));
    mock.findRooms.mockResolvedValue({ rooms: [], doors: 0, windows: 0, passages: 0 });
    await store.load('fp1');
    await store.findRooms();
    expect(store.findMessage()).toBe(
      'No rooms were found on this plan. Plans with solid or double-line walls work best; trace the rooms by hand.',
    );
    expect(store.draft().rooms).toHaveLength(1);
    expect(store.canUndoFind()).toBe(false);
  });

  it('saves first, and reports consent apart from other errors', async () => {
    const { store, mock } = setup(scaled());
    await store.load('fp1');
    store.addRoom(traced.rooms[0].points, 'Kitchen');
    mock.findRooms.mockRejectedValueOnce(new ApiError(403, 'photo_consent_required', 'Forbidden', null, {}));
    expect(await store.findRooms()).toBe('consent');
    expect(mock.updateFloorPlan).toHaveBeenCalledTimes(1); // the kitchen was saved before the plan was read
    expect(store.error()).toBeNull();

    mock.findRooms.mockRejectedValueOnce(
      new ApiError(429, 'too_many_requests', 'Busy', 'The server is busy.', {}),
    );
    expect(await store.findRooms()).toBe('done');
    expect(store.error()).toBe('The server is busy.');
  });

  it('does not read a plan without a scale', async () => {
    const { store, mock } = setup(plan());
    await store.load('fp1');
    await store.findRooms();
    expect(mock.findRooms).not.toHaveBeenCalled();
  });
});

describe('PlanTraceEditor', () => {
  it('shows suggestions with a badge and Keep, and asks for consent once before reading the plan', async () => {
    const mock = api(scaled());
    mock.findRooms.mockRejectedValueOnce(new ApiError(403, 'photo_consent_required', 'Forbidden', null, {}));
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), { provide: ProjectsApi, useValue: mock }],
    });
    const fixture = TestBed.createComponent(PlanTraceEditor);
    const ask = vi.fn(async () => true);
    fixture.componentRef.setInput('planId', 'fp1');
    fixture.componentRef.setInput('askConsent', ask);
    fixture.detectChanges();
    await fixture.whenStable();
    const store = fixture.debugElement.injector.get(PlanTraceStore);
    await store.load('fp1');
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const button = (text: string) =>
      [...host.querySelectorAll('button')].find((b) =>
        b.textContent?.trim().startsWith(text),
      ) as HTMLButtonElement;
    expect(host.textContent).toContain("Our own server reads the plan. It isn't sent anywhere else.");

    button('Find rooms').click();
    await vi.waitFor(() => expect(mock.findRooms).toHaveBeenCalledTimes(2));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(host.querySelectorAll('ol.rooms > li.suggested')).toHaveLength(2);
    expect(host.querySelectorAll('.badge')).toHaveLength(2);
    expect(host.querySelectorAll('polygon.room.suggested')).toHaveLength(2);
    expect(host.textContent).toContain('Check the 2 suggested rooms first: keep or delete them.');
    expect(button('Create 2 rooms').disabled).toBe(true);

    (host.querySelector('button[aria-label="Keep Room 1"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(host.querySelectorAll('ol.rooms > li.suggested')).toHaveLength(1);
    button('Keep all 1').click();
    fixture.detectChanges();
    expect(host.querySelectorAll('.badge')).toHaveLength(0);
    expect(button('Create 2 rooms').disabled).toBe(false);
    fixture.destroy();
  });

  it('says why when consent is not given', async () => {
    const mock = api(scaled());
    mock.findRooms.mockRejectedValue(new ApiError(403, 'photo_consent_required', 'Forbidden', null, {}));
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), { provide: ProjectsApi, useValue: mock }],
    });
    const fixture = TestBed.createComponent(PlanTraceEditor);
    fixture.componentRef.setInput('planId', 'fp1');
    fixture.componentRef.setInput('askConsent', async () => false);
    fixture.detectChanges();
    await fixture.whenStable();
    const store = fixture.debugElement.injector.get(PlanTraceStore);
    await store.load('fp1');
    fixture.detectChanges();
    const find = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Find rooms',
    ) as HTMLButtonElement;
    find.click();
    await vi.waitFor(() =>
      expect(store.error()).toBe('Find rooms needs your agreement to the photo privacy notice first.'),
    );
    expect(mock.findRooms).toHaveBeenCalledTimes(1);
    expect(store.draft().rooms).toEqual([]);
    fixture.destroy();
  });

  it('saves at once and asks the browser to warn when the page is left with unsaved tracing', async () => {
    const mock = api(scaled());
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), { provide: ProjectsApi, useValue: mock }],
    });
    const fixture = TestBed.createComponent(PlanTraceEditor);
    fixture.componentRef.setInput('planId', 'fp1');
    fixture.detectChanges();
    await fixture.whenStable();
    const store = fixture.debugElement.injector.get(PlanTraceStore);
    await store.load('fp1');

    const leave = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(leave()).toBe(false);
    store.addRoom(traced.rooms[0].points, 'Kitchen');
    expect(leave()).toBe(true);
    expect(mock.updateFloorPlan).toHaveBeenCalledTimes(1);
    await store.flush();
    expect(leave()).toBe(false);
    fixture.destroy();
  });

  it('leaves the length of the scale line empty until one is typed, with no error for passing through it', async () => {
    const mock = api(plan());
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), { provide: ProjectsApi, useValue: mock }],
    });
    const fixture = TestBed.createComponent(PlanTraceEditor);
    fixture.componentRef.setInput('planId', 'fp1');
    fixture.detectChanges();
    await fixture.whenStable();
    await fixture.debugElement.injector.get(PlanTraceStore).load('fp1');
    fixture.detectChanges();
    await fixture.whenStable();
    const host = fixture.nativeElement as HTMLElement;
    const field = host.querySelector('sc-length-field input') as HTMLInputElement;
    expect(field.value).toBe('');
    field.dispatchEvent(new Event('blur'));
    fixture.detectChanges();
    expect(host.textContent).not.toContain('Enter a length');

    field.value = '4 m';
    field.dispatchEvent(new Event('input'));
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.debugElement.injector.get(PlanTraceStore).scale()?.lengthMm).toBe(4000);
    fixture.destroy();
  });

  it('walks from the scale to tracing and shows the rooms, their sizes and the create button', async () => {
    vi.useFakeTimers();
    try {
      const mock = api(scaled({ draft: traced }));
      TestBed.configureTestingModule({
        providers: [provideZonelessChangeDetection(), { provide: ProjectsApi, useValue: mock }],
      });
      const fixture = TestBed.createComponent(PlanTraceEditor);
      fixture.componentRef.setInput('planId', 'fp1');
      await vi.advanceTimersByTimeAsync(0);
      fixture.detectChanges();
      await fixture.whenStable();
      const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
      expect(mock.getFloorPlan).toHaveBeenCalledWith('fp1');
      expect(text).toContain('The orange line is 5.00 m');
      expect(text).toContain('4.00 m × 3.00 m');
      const create = [...fixture.nativeElement.querySelectorAll('button')].find((b: HTMLButtonElement) =>
        b.textContent?.includes('Create 1 room'),
      ) as HTMLButtonElement;
      expect(create.disabled).toBe(false);
      // Each room's name suggests the room types, and any name can be typed.
      const name = fixture.nativeElement.querySelector('ol.rooms input[type="text"]') as HTMLInputElement;
      const list = fixture.nativeElement.querySelector(
        `datalist#${name.getAttribute('list')}`,
      ) as HTMLDataListElement;
      expect([...list.options].map((o) => o.value)).toEqual(expect.arrayContaining(['Bedroom', 'Kitchen']));
      fixture.destroy();
    } finally {
      vi.useRealTimers();
    }
  });
});
