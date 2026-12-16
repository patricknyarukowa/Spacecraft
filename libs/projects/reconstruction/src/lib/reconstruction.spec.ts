import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideApiConfig } from '@spacecraft/shared/data-access';
import type { Proposal, ProposedItem, ReconstructionResponse, RoomGeometry } from '@spacecraft/shared/models';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  acceptRequest,
  adviceText,
  confidence,
  cropRegion,
  initialChoices,
  openingTitle,
  isRunning,
  itemTitle,
  progressText,
  setGroup,
  swapItem,
  toggleItem,
  toggleOpening,
  wallLabels,
} from './reconstruction-model';
import { drawCrop } from './photo-crop';
import { PhotoJobStatusComponent } from './photo-job-status';
import { ProposalPlanComponent } from './proposal-plan';
import { ReconstructionApi } from './reconstruction-api';
import { POLL_MS, ReconstructionStore } from './reconstruction.store';
import { TUTORIAL_STEPS, rememberTutorialSeen, shouldShowTutorial } from './tutorial';
import { TutorialArtComponent } from './tutorial-art';

const geometry: RoomGeometry = {
  schemaVersion: 1,
  source: { provider: 'manual', providerVersion: 1 },
  ceilingHeightMm: 2600,
  corners: [
    { id: 'c1', x: 0, y: 0 },
    { id: 'c2', x: 4000, y: 0 },
    { id: 'c3', x: 4000, y: 3000 },
    { id: 'c4', x: 0, y: 3000 },
  ],
  walls: [
    { id: 'w1', from: 'c1', to: 'c2', thicknessMm: 100 },
    { id: 'w2', from: 'c2', to: 'c3', thicknessMm: 100 },
    { id: 'w3', from: 'c3', to: 'c4', thicknessMm: 100 },
    { id: 'w4', from: 'c4', to: 'c1', thicknessMm: 100 },
  ],
  openings: [],
} as unknown as RoomGeometry;

function item(id: string, overrides: Partial<ProposedItem> = {}): ProposedItem {
  return {
    id,
    label: 'bed',
    photoId: 'p1',
    box: { x: 0.2, y: 0.5, w: 0.4, h: 0.3 },
    score: 0.6,
    wallId: 'w1',
    alongMm: 2000,
    extraMm: 0,
    catalogueItemId: `cat-${id}`,
    alternatives: [`alt-${id}`],
    position: { x: 2000, y: 1000, elevationMm: 0 },
    rotationDeg: 180,
    dimensionsMm: { w: 1600, d: 2000, h: 600 },
    anotherRoom: false,
    sightings: 1,
    suggested: true,
    isBox: false,
    ...overrides,
  } as ProposedItem;
}

const proposal: Proposal = {
  schemaVersion: 1,
  items: [item('f1'), item('f2', { suggested: false, anotherRoom: true, label: 'plant' })],
  openings: [
    {
      id: 'pd1',
      type: 'door',
      wallId: 'w2',
      offsetMm: 500,
      widthMm: 820,
      heightMm: 2040,
      sillMm: 0,
      photoId: 'p1',
      box: { x: 0, y: 0, w: 0.2, h: 0.8 },
      score: 0.5,
      suggested: true,
      behindCurtains: false,
    },
    {
      id: 'pw1',
      type: 'window',
      wallId: 'w3',
      offsetMm: 900,
      widthMm: 1400,
      heightMm: 1200,
      sillMm: 900,
      photoId: 'p1',
      box: { x: 0.4, y: 0.1, w: 0.25, h: 0.4 },
      score: 0.6,
      suggested: false,
      behindCurtains: true,
    },
  ],
  notInCatalogue: [],
  doorFound: true,
} as unknown as Proposal;

function job(overrides: Partial<ReconstructionResponse> = {}): ReconstructionResponse {
  return {
    id: 'j1',
    roomId: 'r1',
    status: 'queued',
    step: 'queued',
    progressDone: 0,
    progressTotal: 3,
    input: { schemaVersion: 1, shapeKind: 'rectangle', geometry, photos: [], roomVersion: 'v' },
    check: null,
    proposal: null,
    catalogue: [],
    errorCode: null,
    canBuild: false,
    createdAt: '2026-12-10T10:00:00Z',
    updatedAt: '2026-12-10T10:00:00Z',
    expiresAt: null,
    ...overrides,
  } as ReconstructionResponse;
}

describe('reconstruction model', () => {
  it('names a labelled box as one in the review (ADR-119)', () => {
    expect(itemTitle(item('f1', { label: 'suitcase', isBox: true }))).toBe('Suitcase (box)');
    expect(itemTitle(item('f1', { label: 'television' }))).toBe('TV');
    expect(itemTitle(item('f1', { label: 'tv stand' }))).toBe('TV stand');
    expect(itemTitle(item('f1', { label: 'air conditioner' }))).toBe('Air conditioner');
  });

  it('names walls in plan order', () => {
    expect([...wallLabels(geometry).values()]).toEqual(['Wall 1', 'Wall 2', 'Wall 3', 'Wall 4']);
  });

  it('names a window worked out from curtains as one (ADR-124)', () => {
    expect(openingTitle(proposal.openings[0])).toBe('Door');
    expect(openingTitle(proposal.openings[1])).toBe('Window behind curtains');
    expect(openingTitle({ type: 'window', behindCurtains: false })).toBe('Window');
  });

  it('starts with suggested items and openings, and builds the accept request from the choices', () => {
    let choices = initialChoices(proposal);
    expect([...choices.items.keys()]).toEqual(['f1']);
    expect([...choices.openings]).toEqual(['pd1']);

    choices = swapItem(choices, proposal.items[0], 'alt-f1');
    choices = swapItem(choices, proposal.items[0], 'not-a-suggestion');
    choices = toggleItem(choices, proposal.items[1], true);
    choices = toggleOpening(choices, 'pd1', false);

    expect(acceptRequest(proposal, choices, 'new-design')).toEqual({
      items: [
        { id: 'f1', catalogueItemId: 'alt-f1' },
        { id: 'f2', catalogueItemId: 'cat-f2' },
      ],
      openingIds: [],
      target: 'new-design',
    });
    expect([...toggleItem(choices, proposal.items[0], false).items.keys()]).toEqual(['f2']);
  });

  it('ticks and unticks a whole group, keeping the models already chosen (ADR-125)', () => {
    let choices = swapItem(initialChoices(proposal), proposal.items[0], 'alt-f1');
    choices = setGroup(choices, proposal, 'items', true);
    expect([...choices.items]).toEqual([
      ['f1', 'alt-f1'],
      ['f2', 'cat-f2'],
    ]);
    expect(setGroup(choices, proposal, 'items', false).items.size).toBe(0);
    expect([...setGroup(choices, proposal, 'openings', true).openings]).toEqual(['pd1', 'pw1']);
    const none = setGroup(choices, proposal, 'openings', false);
    expect(none.openings.size).toBe(0);
    expect(none.items).toBe(choices.items);
  });

  it('crops round the found box with a margin, kept inside the photo', () => {
    const region = cropRegion({ x: 0.2, y: 0.5, w: 0.4, h: 0.3 });
    expect(region.x).toBeCloseTo(0.12);
    expect(region.y).toBeCloseTo(0.44);
    expect(region.w).toBeCloseTo(0.56);
    expect(region.h).toBeCloseTo(0.42);
    expect(cropRegion({ x: 0, y: 0.1, w: 1, h: 0.9 })).toEqual({ x: 0, y: expect.closeTo(0, 5), w: 1, h: 1 });
  });

  it('draws the crop at the canvas shape and outlines the box', () => {
    const calls: { name: string; args: number[] }[] = [];
    const ctx = {
      clearRect: () => undefined,
      drawImage: (_img: unknown, ...args: number[]) => calls.push({ name: 'drawImage', args }),
      strokeRect: (...args: number[]) => calls.push({ name: 'strokeRect', args }),
      strokeStyle: '',
      lineWidth: 0,
    };
    const canvas = { width: 400, height: 300, getContext: () => ctx } as unknown as HTMLCanvasElement;
    const image = { naturalWidth: 1000, naturalHeight: 1000 } as unknown as HTMLImageElement;

    // A tall box: the source widens to 4:3 around it.
    drawCrop(canvas, image, { x: 0.45, y: 0.4, w: 0.1, h: 0.2 });
    const [sx, sy, sw, sh, dx, dy, dw, dh] = calls[0].args;
    expect(sw / sh).toBeCloseTo(4 / 3);
    expect(sx + sw / 2).toBeCloseTo(500);
    expect([dx, dy, dw, dh]).toEqual([0, 0, 400, 300]);
    const [bx, by, bw, bh] = calls[1].args;
    // The outline sits where the box is in the crop: centred, its height 0.2 of a 0.28-high region.
    expect(bx + bw / 2).toBeCloseTo(200);
    expect(bh).toBeCloseTo((0.2 / 0.28) * 300);
    expect(by).toBeCloseTo(((400 - sy) / sh) * 300);
  });

  it('describes advice with the photo number and wall name', () => {
    const context = {
      photoNumber: (id: string) => (id === 'p3' ? 3 : null),
      wallLabel: (id: string) => `Wall ${id.slice(1)}`,
    };
    expect(adviceText({ code: 'photo_blurry', blocking: false, photoId: 'p3', wallId: 'w1' }, context)).toBe(
      'Photo 3 is blurry. Hold the phone still, or retake it in better light.',
    );
    expect(
      adviceText({ code: 'wall_without_photo', blocking: false, photoId: null, wallId: 'w4' }, context),
    ).toContain('Wall 4');
    expect(adviceText({ code: 'something_new', blocking: false, photoId: null, wallId: null }, context)).toBe(
      'A photo may give a poor result.',
    );
  });

  it('words progress and confidence', () => {
    expect(progressText('detecting', 2, 8)).toBe('Looking at photo 3 of 8');
    expect(progressText('checking', 8, 8)).toBe('Checking photo 8 of 8');
    expect(progressText('queued', 0, 8)).toBe('Waiting to start');
    expect([confidence(0.7), confidence(0.45), confidence(0.3)]).toEqual(['High', 'Medium', 'Low']);
    expect(isRunning('building')).toBe(true);
    expect(isRunning('proposed')).toBe(false);
  });
});

describe('ReconstructionStore', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideApiConfig({ baseUrl: '' }),
        ReconstructionStore,
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    vi.useRealTimers();
  });

  const flush = () => vi.advanceTimersByTimeAsync(0);

  it('polls a running job until it waits for the user, keeping the review choices', async () => {
    const store = TestBed.inject(ReconstructionStore);
    const loading = store.load('r1');
    http.expectOne('/api/v1/rooms/r1/reconstructions').flush([{ id: 'j1', status: 'building' }]);
    await flush();
    http
      .expectOne('/api/v1/reconstructions/j1')
      .flush(job({ status: 'building', step: 'detecting', progressDone: 1 }));
    await loading;
    expect(store.running()).toBe(true);

    await vi.advanceTimersByTimeAsync(POLL_MS);
    http.expectOne('/api/v1/reconstructions/j1').flush(job({ status: 'proposed', proposal }));
    await flush();
    expect(store.running()).toBe(false);
    expect(store.keptCount()).toBe(1);

    store.keep(proposal.items[1], true);
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    http.expectNone('/api/v1/reconstructions/j1');
    expect(store.keptCount()).toBe(2);
  });

  it('ignores finished jobs when opening the room', async () => {
    const store = TestBed.inject(ReconstructionStore);
    const loading = store.load('r1');
    http.expectOne('/api/v1/rooms/r1/reconstructions').flush([{ id: 'j0', status: 'accepted' }]);
    await loading;
    expect(store.job()).toBeNull();
  });

  it('starts, accepts and reports server refusals with their code', async () => {
    const store = TestBed.inject(ReconstructionStore);
    const loading = store.load('r1');
    http.expectOne('/api/v1/rooms/r1/reconstructions').flush([]);
    await loading;

    const starting = store.start({
      shape: { kind: 'current', lengthMm: null, widthMm: null },
      ceilingHeightMm: null,
      photos: [{ photoId: 'p1', wallId: 'w1' }],
    });
    const request = http.expectOne('/api/v1/rooms/r1/reconstructions');
    expect(request.request.method).toBe('POST');
    request.flush(job({ status: 'proposed', proposal }));
    expect(await starting).toBe(true);

    const refused = store.accept('current');
    http.expectOne('/api/v1/reconstructions/j1/accept').flush(
      {
        code: 'design_not_empty',
        title: 'Conflict',
        status: 409,
        detail: 'The current state already has furniture.',
      },
      { status: 409, statusText: 'Conflict' },
    );
    expect(await refused).toBeNull();
    expect(store.errorCode()).toBe('design_not_empty');

    const accepting = store.accept('new-design');
    const accept = http.expectOne('/api/v1/reconstructions/j1/accept');
    expect(accept.request.body).toEqual({
      items: [{ id: 'f1', catalogueItemId: 'cat-f1' }],
      openingIds: ['pd1'],
      target: 'new-design',
    });
    accept.flush({ roomId: 'r1', designId: 'd9' });
    expect(await accepting).toEqual({ roomId: 'r1', designId: 'd9' });
    expect(store.status()).toBe('accepted');
  });
});

describe('tutorial', () => {
  it('has a drawing for every step on both platforms', () => {
    for (const step of [...TUTORIAL_STEPS.android, ...TUTORIAL_STEPS.web]) {
      const fixture = TestBed.createComponent(TutorialArtComponent);
      fixture.componentRef.setInput('art', step.art);
      fixture.componentRef.setInput('label', step.alt);
      fixture.detectChanges();
      const svg = (fixture.nativeElement as HTMLElement).querySelector('svg');
      expect(svg?.getAttribute('aria-label')).toBe(step.alt);
      expect(svg?.children.length, step.art).toBeGreaterThan(1);
      expect(step.text.length).toBeLessThan(220);
    }
  });
});

describe('tutorial preference', () => {
  afterEach(() => rememberTutorialSeen(false));

  it('shows the tutorial until it is remembered as seen, and again when forgotten', () => {
    expect(shouldShowTutorial()).toBe(true);
    rememberTutorialSeen(true);
    expect(shouldShowTutorial()).toBe(false);
    rememberTutorialSeen(false);
    expect(shouldShowTutorial()).toBe(true);
  });

  it('shows the tutorial when storage is blocked', () => {
    const blocked = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    expect(shouldShowTutorial()).toBe(true);
    blocked.mockRestore();
  });
});

describe('ProposalPlanComponent', () => {
  it('numbers the walls, draws each item and opening, and fades what was removed', () => {
    const fixture = TestBed.createComponent(ProposalPlanComponent);
    fixture.componentRef.setInput('geometry', geometry);
    fixture.componentRef.setInput('proposal', proposal);
    fixture.componentRef.setInput('choices', initialChoices(proposal));
    fixture.componentRef.setInput('highlightWall', 'w2');
    fixture.detectChanges();
    const svg = (fixture.nativeElement as HTMLElement).querySelector('svg') as SVGSVGElement;
    expect([...svg.querySelectorAll('text.wall')].map((t) => t.textContent?.trim())).toEqual([
      '1',
      '2',
      '3',
      '4',
    ]);
    expect(svg.querySelector('text.wall--on')?.textContent?.trim()).toBe('2');
    const items = [...svg.querySelectorAll('polygon.item')];
    expect(items).toHaveLength(2);
    expect(items.map((i) => i.classList.contains('faded'))).toEqual([false, true]);
    expect(items[0].getAttribute('points')?.split(' ')).toHaveLength(4);
    // The door on wall 2 (x = 4000, from y = 0 north) runs 500..1320 mm along it; SVG y is flipped (3000 - y).
    const door = svg.querySelector('line.door') as SVGLineElement;
    expect([door.getAttribute('x1'), door.getAttribute('y1'), door.getAttribute('y2')]).toEqual([
      '4000',
      '2500',
      '1680',
    ]);
  });
});

describe('ProposalPlanComponent in the review (ADR-125)', () => {
  it('makes items, doors and windows buttons that pick their row, and marks the picked one', () => {
    const fixture = TestBed.createComponent(ProposalPlanComponent);
    fixture.componentRef.setInput('geometry', geometry);
    fixture.componentRef.setInput('proposal', proposal);
    fixture.componentRef.setInput('interactive', true);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const picks: unknown[] = [];
    fixture.componentInstance.pickedChange.subscribe((p) => picks.push(p));

    const buttons = [...el.querySelectorAll('[role=button]')];
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual([
      'Door',
      'Window behind curtains',
      '1. Bed',
      '2. Plant',
    ]);
    (buttons[2] as SVGElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    buttons[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(picks).toEqual([
      { kind: 'item', id: 'f1' },
      { kind: 'opening', id: 'pw1' },
    ]);

    fixture.componentRef.setInput('picked', { kind: 'item', id: 'f1' });
    fixture.detectChanges();
    expect(buttons[2].classList.contains('pick--on')).toBe(true);
    expect(buttons[2].getAttribute('aria-pressed')).toBe('true');
  });

  it('stays a picture outside the review', () => {
    const fixture = TestBed.createComponent(ProposalPlanComponent);
    fixture.componentRef.setInput('geometry', geometry);
    fixture.componentRef.setInput('proposal', proposal);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('svg')?.getAttribute('role')).toBe('img');
    expect(el.querySelectorAll('[role=button], .hit')).toHaveLength(0);
  });
});

describe('PhotoJobStatusComponent', () => {
  async function render(jobs: unknown[]): Promise<HTMLElement> {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: ReconstructionApi, useValue: { list: vi.fn().mockResolvedValue(jobs) } },
      ],
    });
    const fixture = TestBed.createComponent(PhotoJobStatusComponent);
    fixture.componentRef.setInput('roomId', 'r1');
    fixture.componentRef.setInput('link', ['/app/rooms', 'r1', 'from-photos']);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('links to a result waiting for review', async () => {
    const el = await render([
      { id: 'j0', status: 'accepted' },
      { id: 'j1', status: 'proposed' },
    ]);
    expect(el.textContent).toContain('ready to review');
    expect(el.querySelector('a')?.getAttribute('href')).toBe('/app/rooms/r1/from-photos');
  });

  it('says when a job is still running, and shows nothing for finished jobs', async () => {
    expect((await render([{ id: 'j1', status: 'building' }])).textContent).toContain('being made');
    TestBed.resetTestingModule();
    expect((await render([{ id: 'j1', status: 'cancelled' }])).querySelector('p')).toBeNull();
  });
});
